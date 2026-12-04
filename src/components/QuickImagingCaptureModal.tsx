import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  FileText,
  FlipHorizontal2,
  FolderOpen,
  RefreshCw,
  RotateCw,
  ScanLine,
  Sparkles,
  SwitchCamera,
  X,
} from 'lucide-react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, OperationType, reportFirestoreListenerError } from '../lib/firebase';
import { generateSafeId, todayISO } from '../lib/formatters';
import { compressCanvasToSafeDataUrl, compressFileToSafeDataUrl } from '../lib/imageCompression';
import { ImagingCategory, Patient, PatientImaging } from '../types/dental';
import { ClinicalImageAnnotator } from './ClinicalImageAnnotator';

interface QuickImagingCaptureModalProps {
  patient: Patient;
  userUid: string;
  initialMode?: 'imaging' | 'document';
  initialCategory?: ImagingCategory;
  initialToothRef?: string;
  initialImageToAnnotate?: PatientImaging | null;
  onEnsurePatientExists?: (patientId: string) => Promise<void>;
  onClose: () => void;
  onCaptured?: (image: PatientImaging) => void;
  onOpenImagingTab?: () => void;
  onLogActivity: (detail: string) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

const IMAGING_CATEGORIES: ImagingCategory[] = [
  'Photo Clinique',
  'Cliché Intra-oral',
  'Photo Avant',
  'Photo Après',
  'Rétro-alvéolaire',
  'Panoramique',
  'Téléradiographie',
  'Ordonnance',
  'Rapport médical',
  'Compte-rendu',
  'Feuille de soins',
  'Document',
];

const DOCUMENT_SCAN_CATEGORIES: ImagingCategory[] = [
  'Ordonnance',
  'Rapport médical',
  'Compte-rendu',
  'Feuille de soins',
  'Document',
];

const QUICK_PHOTO_PRESETS: ImagingCategory[] = [
  'Photo Clinique',
  'Cliché Intra-oral',
  'Photo Avant',
  'Photo Après',
];

const QUICK_DOCUMENT_PRESETS: ImagingCategory[] = [
  'Ordonnance',
  'Rapport médical',
  'Compte-rendu',
  'Feuille de soins',
  'Document',
];

type ScanFilterMode = 'original' | 'bw_scan' | 'color_boost';

function isDocumentCategory(cat: ImagingCategory): boolean {
  return DOCUMENT_SCAN_CATEGORIES.includes(cat);
}

async function processCapturedImage(
  sourceDataUrl: string,
  filter: ScanFilterMode,
  rotationDeg: number
): Promise<string> {
  if (filter === 'original' && rotationDeg % 360 === 0) {
    return sourceDataUrl;
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Impossible de traiter l'image capturée."));
    el.src = sourceDataUrl;
  });

  const normalizedRot = ((rotationDeg % 360) + 360) % 360;
  const swapDims = normalizedRot === 90 || normalizedRot === 270;
  const w = swapDims ? img.height : img.width;
  const h = swapDims ? img.width : img.height;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return sourceDataUrl;

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate((normalizedRot * Math.PI) / 180);
  if (filter === 'bw_scan') {
    ctx.filter = 'grayscale(100%) contrast(175%) brightness(112%)';
  } else if (filter === 'color_boost') {
    ctx.filter = 'contrast(128%) brightness(106%) saturate(118%)';
  }
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  ctx.restore();

  return compressCanvasToSafeDataUrl(canvas, 1400, 840000);
}

export const QuickImagingCaptureModal: React.FC<QuickImagingCaptureModalProps> = ({
  patient,
  userUid,
  initialMode,
  initialCategory = 'Photo Clinique',
  initialToothRef = '',
  initialImageToAnnotate = null,
  onEnsurePatientExists,
  onClose,
  onCaptured,
  onOpenImagingTab,
  onLogActivity,
  onToast,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const isMountedRef = useRef(true);
  const streamRequestIdRef = useRef(0);
  const nativeCameraInputRef = useRef<HTMLInputElement>(null);
  const scannerFileInputRef = useRef<HTMLInputElement>(null);

  const resolvedInitialCat: ImagingCategory =
    initialImageToAnnotate?.category ||
    (initialMode === 'document' && !isDocumentCategory(initialCategory)
      ? 'Ordonnance'
      : initialCategory);

  const [captureMode, setCaptureMode] = useState<'imaging' | 'document'>(
    initialMode || (isDocumentCategory(resolvedInitialCat) ? 'document' : 'imaging')
  );
  const [category, setCategory] = useState<ImagingCategory>(resolvedInitialCat);
  const [toothRef, setToothRef] = useState(
    initialImageToAnnotate?.toothRef || initialToothRef
  );
  const [title, setTitle] = useState(
    initialImageToAnnotate ? `${initialImageToAnnotate.title} (Annoté)` : ''
  );
  const [notes, setNotes] = useState(initialImageToAnnotate?.notes || '');

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [mirrorHorizontal, setMirrorHorizontal] = useState(false);

  const [cameraStatus, setCameraStatus] = useState<'starting' | 'ready' | 'unavailable'>('starting');
  const [cameraError, setCameraError] = useState<string>('');

  const [rawCapturedDataUrl, setRawCapturedDataUrl] = useState<string | null>(
    initialImageToAnnotate?.dataUrl || null
  );
  const [pendingImageDataUrl, setPendingImageDataUrl] = useState<string | null>(
    initialImageToAnnotate?.dataUrl || null
  );
  const [scanFilter, setScanFilter] = useState<ScanFilterMode>('original');
  const [rotationDeg, setRotationDeg] = useState(0);
  const [applyingFilter, setApplyingFilter] = useState(false);

  const [pendingFallbackName, setPendingFallbackName] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [capturedCount, setCapturedCount] = useState(0);
  const [lastSavedThumb, setLastSavedThumb] = useState<string | null>(null);

  const stopStream = useCallback(() => {
    streamRequestIdRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopStream();
    };
  }, [stopStream]);

  useEffect(() => {
    if (!rawCapturedDataUrl) {
      setPendingImageDataUrl(null);
      return;
    }
    let cancelled = false;
    setApplyingFilter(true);
    void processCapturedImage(rawCapturedDataUrl, scanFilter, rotationDeg)
      .then((processed) => {
        if (!cancelled) setPendingImageDataUrl(processed);
      })
      .catch(() => {
        if (!cancelled) setPendingImageDataUrl(rawCapturedDataUrl);
      })
      .finally(() => {
        if (!cancelled) setApplyingFilter(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rawCapturedDataUrl, scanFilter, rotationDeg]);

  const refreshVideoDevices = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (!isMountedRef.current) return;
      const cams = devices.filter((d) => d.kind === 'videoinput');
      setVideoDevices(cams);
    } catch {
      // Ignore enumeration errors on restricted browsers
    }
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user', deviceId?: string) => {
      stopStream();
      const requestId = streamRequestIdRef.current;
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setCameraStatus('unavailable');
        setCameraError(
          "Caméra en direct indisponible dans ce navigateur. Utilisez « Caméra mobile » ou « Fichier / Scanner » ci-dessous."
        );
        return;
      }

      setCameraStatus('starting');
      setCameraError('');
      try {
        let stream: MediaStream;
        if (deviceId) {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              deviceId: { exact: deviceId },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
            audio: false,
          });
        } else {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                facingMode: { ideal: mode },
                width: { ideal: 1920 },
                height: { ideal: 1080 },
              },
              audio: false,
            });
          } catch {
            stream = await navigator.mediaDevices.getUserMedia({
              video: true,
              audio: false,
            });
          }
        }

        if (!isMountedRef.current || streamRequestIdRef.current !== requestId) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        if (!isMountedRef.current || streamRequestIdRef.current !== requestId) {
          stopStream();
          return;
        }
        setCameraStatus('ready');
        void refreshVideoDevices();
      } catch {
        if (!isMountedRef.current || streamRequestIdRef.current !== requestId) return;
        setCameraStatus('unavailable');
        setCameraError(
          "Accès caméra refusé ou aucune caméra détectée. Vous pouvez ouvrir l'appareil photo natif, importer un fichier ou coller une capture (Ctrl+V)."
        );
      }
    },
    [refreshVideoDevices, stopStream]
  );

  // Start camera only while in live capture mode (no pending image to review/annotate)
  useEffect(() => {
    if (rawCapturedDataUrl) {
      stopStream();
      return;
    }
    void startCamera(facingMode, selectedDeviceId || undefined);
    return () => {
      stopStream();
    };
  }, [facingMode, rawCapturedDataUrl, selectedDeviceId, startCamera, stopStream]);

  const handleSwitchMode = (nextMode: 'imaging' | 'document') => {
    setCaptureMode(nextMode);
    if (nextMode === 'document' && !isDocumentCategory(category)) {
      setCategory('Ordonnance');
      setToothRef('');
    } else if (nextMode === 'imaging' && isDocumentCategory(category)) {
      setCategory('Photo Clinique');
    }
  };

  const attachDataUrlToPatient = useCallback(
    async (dataUrl: string, hasAnnotations: boolean) => {
      if (dataUrl.length > 880000) {
        onToast('Image trop volumineuse après compression.', 'error');
        return;
      }
      setSaving(true);
      try {
        const nowTime = new Date().toLocaleTimeString('fr-FR', {
          hour: '2-digit',
          minute: '2-digit',
        });
        const cleanTitle = (
          title.trim() ||
          pendingFallbackName ||
          `${category}${hasAnnotations ? ' (Annoté)' : ''} (${nowTime})`
        ).slice(0, 145);
        const imgId = generateSafeId('img');
        const dateStr = todayISO();

        const payload = {
          patientId: patient.id,
          title: cleanTitle,
          category,
          toothRef: captureMode === 'document' ? '' : toothRef.trim().slice(0, 30),
          date: dateStr,
          dataUrl,
          notes: notes.trim().slice(0, 390),
          uploadedBy: userUid,
          createdAt: serverTimestamp(),
        };

        if (onEnsurePatientExists) {
          await onEnsurePatientExists(patient.id);
        }

        await setDoc(doc(db, 'patients', patient.id, 'imaging', imgId), payload);

        onCaptured?.({
          id: imgId,
          patientId: patient.id,
          title: cleanTitle,
          category,
          toothRef: captureMode === 'document' ? undefined : toothRef.trim().slice(0, 30) || undefined,
          date: dateStr,
          dataUrl,
          notes: notes.trim() || undefined,
          uploadedBy: userUid,
        });

        onLogActivity(`${category} · ${cleanTitle}${hasAnnotations ? ' [Annoté]' : ''}`);
        setCapturedCount((c) => c + 1);
        setLastSavedThumb(dataUrl);
        setTitle('');
        setPendingFallbackName(undefined);
        onToast(
          captureMode === 'document'
            ? `${category} scanné(e) et intégré(e) au dossier patient.`
            : hasAnnotations
            ? 'Cliché annoté et enregistré dans le dossier patient.'
            : 'Cliché capturé et attaché au dossier patient.',
          'success'
        );

        if (initialImageToAnnotate) {
          onClose();
        } else {
          setRawCapturedDataUrl(null);
          setPendingImageDataUrl(null);
          setRotationDeg(0);
          setScanFilter('original');
        }
      } catch (err) {
        onToast("Impossible d'enregistrer le document/cliché dans le dossier.", 'error');
        reportFirestoreListenerError(err, OperationType.CREATE, `patients/${patient.id}/imaging`);
      } finally {
        setSaving(false);
      }
    },
    [
      captureMode,
      category,
      initialImageToAnnotate,
      notes,
      onCaptured,
      onClose,
      onEnsurePatientExists,
      onLogActivity,
      onToast,
      patient.id,
      pendingFallbackName,
      title,
      toothRef,
      userUid,
    ]
  );

  const handleCaptureSnapshot = async () => {
    if (saving) return;
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) {
      onToast("Flux vidéo en cours d'initialisation, patientez un instant.", 'info');
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      if (mirrorHorizontal) {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const dataUrl = await compressCanvasToSafeDataUrl(canvas, 1400, 840000);
      setPendingFallbackName(undefined);
      setRotationDeg(0);
      setScanFilter(captureMode === 'document' ? 'color_boost' : 'original');
      setRawCapturedDataUrl(dataUrl);
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Erreur lors de la capture d'image.", 'error');
    }
  };

  const handleFilePicked = useCallback(
    async (file: File | undefined | null) => {
      if (!file || saving) return;
      if (!file.type.startsWith('image/')) {
        onToast('Veuillez sélectionner un fichier image (JPEG, PNG, WebP...).', 'error');
        return;
      }
      try {
        const dataUrl = await compressFileToSafeDataUrl(file, 1400, 840000);
        const baseName = file.name ? file.name.replace(/\.[^.]+$/, '') : undefined;
        setPendingFallbackName(baseName);
        setRotationDeg(0);
        setScanFilter(captureMode === 'document' ? 'color_boost' : 'original');
        setRawCapturedDataUrl(dataUrl);
      } catch (error) {
        onToast(error instanceof Error ? error.message : 'Erreur lecture image.', 'error');
      }
    },
    [captureMode, onToast, saving]
  );

  // Support Ctrl+V (copier-coller direct depuis logiciel radio/scanner)
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      if (saving) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void handleFilePicked(blob);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [handleFilePicked, saving]);

  const activePresets =
    captureMode === 'document' ? QUICK_DOCUMENT_PRESETS : QUICK_PHOTO_PRESETS;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/65 dark:bg-slate-950/85 p-0 sm:p-4 pt-safe pb-safe">
      <div className="w-full max-w-3xl rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[95dvh]">
        {/* En-tête */}
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-4 sm:px-5 py-3.5 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-50 dark:bg-sky-950/60 text-[#1598C7] dark:text-sky-400 shrink-0">
              {captureMode === 'document' ? (
                <ScanLine className="h-4.5 w-4.5" />
              ) : (
                <Camera className="h-4.5 w-4.5" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                {pendingImageDataUrl
                  ? `Aperçu & Intégration — ${patient.firstName} ${patient.lastName}`
                  : captureMode === 'document'
                  ? `Scanner Document (Ordonnance / Rapport) — ${patient.firstName} ${patient.lastName}`
                  : `Caméra Clinique & Intra-orale — ${patient.firstName} ${patient.lastName}`}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {pendingImageDataUrl
                  ? 'Ajustez la netteté, pivotez, annotez ou enregistrez directement dans le dossier patient'
                  : captureMode === 'document'
                  ? `Numérisez ordonnances, rapports ou feuilles de soins par caméra — Dossier ${patient.fileNumber}`
                  : `Capture photo clinique, caméra intra-orale ou scanner — Dossier ${patient.fileNumber}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopStream();
              onClose();
            }}
            aria-label="Fermer la capture imagerie"
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 min-h-[40px] min-w-[40px] flex items-center justify-center"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Corps scrollable */}
        <div className="p-4 sm:p-5 space-y-3.5 text-xs overflow-y-auto overscroll-contain">
          {/* Switch Mode Caméra Clinique vs Scanner Document */}
          {!initialImageToAnnotate && (
            <div className="grid grid-cols-2 gap-1.5 sm:gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-1">
              <button
                type="button"
                onClick={() => handleSwitchMode('imaging')}
                className={`flex items-center justify-center gap-1.5 sm:gap-2 rounded-lg px-2 sm:px-3 py-2 text-xs font-semibold transition-colors min-h-[38px] ${
                  captureMode === 'imaging'
                    ? 'bg-white dark:bg-slate-900 text-[#163B63] dark:text-sky-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Camera className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden whitespace-nowrap">Photo / Radio</span>
                <span className="hidden sm:inline">Photo / Imagerie dentaire</span>
              </button>
              <button
                type="button"
                onClick={() => handleSwitchMode('document')}
                className={`flex items-center justify-center gap-1.5 sm:gap-2 rounded-lg px-2 sm:px-3 py-2 text-xs font-semibold transition-colors min-h-[38px] ${
                  captureMode === 'document'
                    ? 'bg-white dark:bg-slate-900 text-[#163B63] dark:text-sky-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <FileText className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden whitespace-nowrap">Scanner Doc</span>
                <span className="hidden sm:inline">Scanner Document (Ordonnance / Rapport)</span>
              </button>
            </div>
          )}

          {/* Raccourcis rapides */}
          <div className="flex flex-wrap items-center gap-1.5">
            {activePresets.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setCategory(preset)}
                className={`rounded-lg px-3 py-1.5 text-[11px] font-medium transition-colors min-h-[34px] ${
                  category === preset
                    ? 'bg-[#163B63] dark:bg-sky-600 text-white'
                    : 'border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                {preset}
              </button>
            ))}
          </div>

          {/* Paramètres du document / cliché */}
          <div className={`grid grid-cols-1 ${captureMode === 'document' ? 'sm:grid-cols-2' : 'sm:grid-cols-3'} gap-2.5`}>
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                Catégorie
              </label>
              <select
                value={category}
                onChange={(e) => {
                  const next = e.target.value as ImagingCategory;
                  setCategory(next);
                  setCaptureMode(isDocumentCategory(next) ? 'document' : 'imaging');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 min-h-[40px]"
              >
                {IMAGING_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
            {captureMode !== 'document' && (
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Dent réf. (FDI)
                </label>
                <input
                  type="text"
                  value={toothRef}
                  onChange={(e) => setToothRef(e.target.value)}
                  placeholder="Ex: 16, 21..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono min-h-[40px]"
                />
              </div>
            )}
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                {captureMode === 'document' ? 'Titre du document' : 'Libellé (optionnel)'}
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  captureMode === 'document'
                    ? 'Ex: Ordonnance Dr. Alami / Bilan sanguin'
                    : 'Auto si vide'
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 min-h-[40px]"
              />
            </div>
          </div>

          {/* Étape 2 : Prévisualisation, Filtre Scanner & Annotation */}
          {pendingImageDataUrl ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 p-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 mr-1">
                    <Sparkles className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                    <span>Rendu scan :</span>
                  </span>
                  {(
                    [
                      ['original', 'Original'],
                      ['color_boost', 'Document Couleur'],
                      ['bw_scan', 'Noir & Blanc Net'],
                    ] as const
                  ).map(([modeId, modeLabel]) => (
                    <button
                      key={modeId}
                      type="button"
                      disabled={applyingFilter}
                      onClick={() => setScanFilter(modeId)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        scanFilter === modeId
                          ? 'bg-sky-600 text-white'
                          : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
                      }`}
                    >
                      {modeLabel}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={applyingFilter}
                  onClick={() => setRotationDeg((r) => (r + 90) % 360)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  <span>Pivoter 90°</span>
                </button>
              </div>

              <div>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={
                    captureMode === 'document'
                      ? 'Observation sur le document (ex: ordonnance externe, radio apportée par le patient...)'
                      : 'Note clinique rapide (optionnel — ex: contrôle post-opératoire J+7, carie mésiale)'
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs min-h-[40px]"
                />
              </div>

              <ClinicalImageAnnotator
                imageDataUrl={pendingImageDataUrl}
                saving={saving || applyingFilter}
                retakeLabel={initialImageToAnnotate ? 'Ouvrir la caméra' : 'Reprendre la photo'}
                onRetake={() => {
                  setRawCapturedDataUrl(null);
                  setPendingImageDataUrl(null);
                  setPendingFallbackName(undefined);
                  setRotationDeg(0);
                  setScanFilter('original');
                }}
                onSave={({ dataUrl, hasAnnotations }) =>
                  attachDataUrlToPatient(dataUrl, hasAnnotations)
                }
              />
            </>
          ) : (
            /* Étape 1 : Viseur Caméra en direct */
            <>
              <div className="relative rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950 overflow-hidden aspect-[4/3] sm:aspect-video flex items-center justify-center">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  style={mirrorHorizontal ? { transform: 'scaleX(-1)' } : undefined}
                  className={`h-full w-full object-contain ${
                    cameraStatus === 'ready' ? 'block' : 'hidden'
                  }`}
                />

                {/* Cadre guide visuel pour scanner un document A4 / ordonnance */}
                {cameraStatus === 'ready' && captureMode === 'document' && (
                  <div className="pointer-events-none absolute inset-4 sm:inset-6 rounded-xl border-2 border-dashed border-sky-400/75 flex items-end justify-center pb-2">
                    <span className="rounded-full bg-slate-900/75 px-3 py-1 text-[10px] font-medium text-sky-200">
                      Cadrez le document papier (ordonnance, rapport) à plat
                    </span>
                  </div>
                )}

                {cameraStatus === 'starting' && (
                  <div className="text-center text-slate-300 p-6 space-y-2">
                    <Camera className="h-7 w-7 mx-auto text-sky-400 animate-pulse" />
                    <p className="text-xs font-medium">Activation de la caméra en cours...</p>
                  </div>
                )}

                {cameraStatus === 'unavailable' && (
                  <div className="text-center text-slate-300 p-5 max-w-md space-y-3">
                    <ScanLine className="h-7 w-7 mx-auto text-sky-400" />
                    <p className="text-xs leading-relaxed text-slate-300">{cameraError}</p>
                    <button
                      type="button"
                      onClick={() => void startCamera(facingMode, selectedDeviceId || undefined)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-white hover:bg-slate-700 min-h-[40px]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Réessayer la caméra</span>
                    </button>
                  </div>
                )}

                {cameraStatus === 'ready' && (
                  <div className="absolute top-2.5 right-2.5 left-2.5 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
                    <div className="flex items-center gap-1.5 pointer-events-auto">
                      {videoDevices.length > 1 && (
                        <select
                          aria-label="Choisir la caméra"
                          value={selectedDeviceId}
                          onChange={(e) => setSelectedDeviceId(e.target.value)}
                          className="max-w-[180px] rounded-lg bg-slate-900/85 border border-slate-700 px-2.5 py-1.5 text-[11px] font-medium text-white"
                        >
                          <option value="">Caméra auto ({facingMode === 'environment' ? 'Arrière' : 'Avant'})</option>
                          {videoDevices.map((dev, idx) => (
                            <option key={dev.deviceId} value={dev.deviceId}>
                              {dev.label || `Caméra ${idx + 1}`}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 pointer-events-auto">
                      <button
                        type="button"
                        onClick={() => setMirrorHorizontal((v) => !v)}
                        title="Inverser horizontalement (miroir intra-oral)"
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                          mirrorHorizontal
                            ? 'bg-sky-600 border-sky-500 text-white'
                            : 'bg-slate-900/80 border-slate-700 text-white hover:bg-slate-800'
                        }`}
                      >
                        <FlipHorizontal2 className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Miroir</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDeviceId('');
                          setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'));
                        }}
                        title="Basculer caméra avant / arrière"
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900/80 border border-slate-700 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800"
                      >
                        <SwitchCamera className="h-3.5 w-3.5" />
                        <span>{facingMode === 'environment' ? 'Caméra avant' : 'Caméra arrière'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Notes optionnelles */}
              <div>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={
                    captureMode === 'document'
                      ? 'Observation sur le document (ex: ordonnance antibiotique, compte-rendu spécialiste...)'
                      : 'Note clinique rapide (optionnel — ex: contrôle post-opératoire J+7)'
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs min-h-[40px]"
                />
              </div>

              {/* Inputs cachés pour Caméra appareil & Scanner/Fichier */}
              <input
                ref={nativeCameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => {
                  void handleFilePicked(e.target.files?.[0]);
                  e.target.value = '';
                }}
                className="hidden"
              />
              <input
                ref={scannerFileInputRef}
                type="file"
                accept="image/*"
                onChange={(e) => {
                  void handleFilePicked(e.target.files?.[0]);
                  e.target.value = '';
                }}
                className="hidden"
              />

              {/* Actions de capture & import */}
              <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => nativeCameraInputRef.current?.click()}
                    className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 min-h-[42px]"
                  >
                    <Camera className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                    <span>Caméra mobile</span>
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => scannerFileInputRef.current?.click()}
                    className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 min-h-[42px]"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300" />
                    <span>Fichier / Scanner</span>
                  </button>
                </div>

                {cameraStatus === 'ready' && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleCaptureSnapshot()}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#163B63] dark:bg-sky-600 px-5 py-2.5 font-semibold text-white hover:bg-[#0F2C4C] dark:hover:bg-sky-500 disabled:opacity-60 shadow-xs min-h-[44px]"
                  >
                    {captureMode === 'document' ? (
                      <ScanLine className="h-4 w-4" />
                    ) : (
                      <Camera className="h-4 w-4" />
                    )}
                    <span>
                      {captureMode === 'document' ? 'Numériser le document' : 'Prendre la photo'}
                    </span>
                  </button>
                )}
              </div>
            </>
          )}

          {/* Confirmation des captures de la session */}
          {capturedCount > 0 && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {lastSavedThumb && (
                  <img
                    src={lastSavedThumb}
                    alt="Dernier enregistrement"
                    className="h-10 w-10 rounded-lg object-cover border border-emerald-200 dark:border-emerald-800 shrink-0"
                  />
                )}
                <div className="min-w-0">
                  <p className="inline-flex items-center gap-1 font-semibold text-emerald-800 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {capturedCount} élément{capturedCount > 1 ? 's' : ''} enregistré
                      {capturedCount > 1 ? 's' : ''} au dossier
                    </span>
                  </p>
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                    Vous pouvez continuer les scans ou consulter l&apos;onglet Imagerie &amp; Documents.
                  </p>
                </div>
              </div>
              {onOpenImagingTab && (
                <button
                  type="button"
                  onClick={() => {
                    stopStream();
                    onOpenImagingTab();
                    onClose();
                  }}
                  className="rounded-lg bg-emerald-600 px-3 py-2 text-[11px] font-medium text-white hover:bg-emerald-700 whitespace-nowrap shrink-0 min-h-[36px]"
                >
                  Voir Documents &amp; Imagerie
                </button>
              )}
            </div>
          )}

          <p className="text-[10px] text-slate-400 dark:text-slate-500 text-center">
            Astuce PC : vous pouvez aussi coller une image ou scan avec Ctrl+V pour l&apos;intégrer au dossier.
          </p>
        </div>
      </div>
    </div>
  );
};
