const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const textEncoder = new TextEncoder();

export interface ZipEntryInput {
  name: string;
  data: Uint8Array | string;
  executable?: boolean;
}

export function buildZipBlob(entries: ZipEntryInput[]): Blob {
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    const dataBytes =
      typeof entry.data === 'string' ? textEncoder.encode(entry.data) : entry.data;
    const checksum = crc32(dataBytes);

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // compression: STORE
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra length
    lfh.set(nameBytes, 30);

    localChunks.push(lfh, dataBytes);

    // Central Directory Header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    const unixMode = entry.executable ? 0o100755 : 0o100644;
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, (3 << 8) | 20, true); // version made by: Unix (3), zip 2.0
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 filename
    cv.setUint16(10, 0, true); // STORE
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra length
    cv.setUint16(32, 0, true); // comment length
    cv.setUint16(34, 0, true); // disk number
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, (unixMode << 16) >>> 0, true); // external Unix permissions
    cv.setUint32(42, offset, true); // relative offset of local header
    cdh.set(nameBytes, 46);

    centralChunks.push(cdh);
    offset += lfh.length + dataBytes.length;
  }

  let centralSize = 0;
  for (const chunk of centralChunks) centralSize += chunk.length;

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localChunks, ...centralChunks, eocd] as BlobPart[], {
    type: 'application/zip',
  });
}

function buildIcnsBytes(png256: Uint8Array, png512: Uint8Array): Uint8Array {
  // Apple ICNS container with 'ic08' (256x256 PNG) and 'ic09' (512x512 PNG)
  const totalSize = 8 + (8 + png256.length) + (8 + png512.length);
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  out.set(textEncoder.encode('icns'), 0);
  view.setUint32(4, totalSize, false);

  let pos = 8;
  out.set(textEncoder.encode('ic08'), pos);
  view.setUint32(pos + 4, 8 + png256.length, false);
  out.set(png256, pos + 8);
  pos += 8 + png256.length;

  out.set(textEncoder.encode('ic09'), pos);
  view.setUint32(pos + 4, 8 + png512.length, false);
  out.set(png512, pos + 8);

  return out;
}

async function fetchBinaryAsset(path: string): Promise<Uint8Array> {
  const res = await fetch(path);
  if (!res.ok) {
    throw new Error(`Impossible de charger la ressource ${path}`);
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function sanitizeShellUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {
    // Fallback below
  }
  return 'https://dentaflow.local';
}

async function renderPngToRgbaCanvas(
  pngBytes: Uint8Array,
  size: number
): Promise<{ rgba: Uint8ClampedArray; pngRgbaBytes: Uint8Array }> {
  const blob = new Blob([pngBytes as BlobPart], { type: 'image/png' });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image load failed'));
      el.src = objectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas unavailable');
    }
    ctx.clearRect(0, 0, size, size);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, size, size);

    const imageData = ctx.getImageData(0, 0, size, size);
    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error('PNG encode failed'))),
        'image/png'
      );
    });
    const pngRgbaBytes = new Uint8Array(await pngBlob.arrayBuffer());
    return { rgba: imageData.data, pngRgbaBytes };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function encodeBmpDibForIco(size: number, rgba: Uint8ClampedArray): Uint8Array {
  const headerSize = 40;
  const xorSize = size * size * 4;
  const andRowStride = Math.ceil(size / 32) * 4;
  const andSize = andRowStride * size;
  const out = new Uint8Array(headerSize + xorSize + andSize);
  const view = new DataView(out.buffer);

  // BITMAPINFOHEADER (40 bytes)
  view.setUint32(0, headerSize, true);
  view.setInt32(4, size, true);
  view.setInt32(8, size * 2, true); // XOR + AND height
  view.setUint16(12, 1, true); // planes
  view.setUint16(14, 32, true); // 32-bit BGRA
  view.setUint32(16, 0, true); // BI_RGB
  view.setUint32(20, xorSize + andSize, true);

  // Bottom-up BGRA pixels
  let dst = headerSize;
  for (let y = size - 1; y >= 0; y--) {
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 4;
      out[dst++] = rgba[src + 2]; // B
      out[dst++] = rgba[src + 1]; // G
      out[dst++] = rgba[src]; // R
      out[dst++] = rgba[src + 3]; // A
    }
  }

  // AND mask stays zeroed (alpha channel provides full 8-bit transparency)
  return out;
}

function packIcoEntries(entries: Array<{ size: number; data: Uint8Array }>): Uint8Array {
  const dirSize = 6 + 16 * entries.length;
  let totalPayload = 0;
  for (const e of entries) totalPayload += e.data.length;

  const out = new Uint8Array(dirSize + totalPayload);
  const view = new DataView(out.buffer);

  // ICONDIR (6 bytes)
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true); // 1 = ICO
  view.setUint16(4, entries.length, true);

  let dataOffset = dirSize;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const entryOffset = 6 + i * 16;
    const dim = entry.size >= 256 ? 0 : entry.size;
    out[entryOffset] = dim;
    out[entryOffset + 1] = dim;
    out[entryOffset + 2] = 0;
    out[entryOffset + 3] = 0;
    view.setUint16(entryOffset + 4, 1, true);
    view.setUint16(entryOffset + 6, 32, true);
    view.setUint32(entryOffset + 8, entry.data.length, true);
    view.setUint32(entryOffset + 12, dataOffset, true);

    out.set(entry.data, dataOffset);
    dataOffset += entry.data.length;
  }

  return out;
}

async function buildWindowsIcoBytes(png256: Uint8Array): Promise<Uint8Array> {
  try {
    const [s16, s32, s48, s256] = await Promise.all([
      renderPngToRgbaCanvas(png256, 16),
      renderPngToRgbaCanvas(png256, 32),
      renderPngToRgbaCanvas(png256, 48),
      renderPngToRgbaCanvas(png256, 256),
    ]);
    return packIcoEntries([
      { size: 16, data: encodeBmpDibForIco(16, s16.rgba) },
      { size: 32, data: encodeBmpDibForIco(32, s32.rgba) },
      { size: 48, data: encodeBmpDibForIco(48, s48.rgba) },
      { size: 256, data: s256.pngRgbaBytes },
    ]);
  } catch {
    return packIcoEntries([{ size: 256, data: png256 }]);
  }
}

function toWindowsText(content: string, withUtf8Bom = false): Uint8Array {
  const crlf = content.replace(/\r?\n/g, '\r\n');
  const encoded = textEncoder.encode(crlf);
  if (!withUtf8Bom) return encoded;
  const withBom = new Uint8Array(3 + encoded.length);
  withBom[0] = 0xef;
  withBom[1] = 0xbb;
  withBom[2] = 0xbf;
  withBom.set(encoded, 3);
  return withBom;
}

export async function downloadWindowsAppPackage(rawOrigin?: string): Promise<void> {
  const appUrl = sanitizeShellUrl(
    rawOrigin || (typeof window !== 'undefined' ? window.location.origin : '')
  );
  const isDevProxyUrl = appUrl.includes('://ais-dev-');
  const png256 = await fetchBinaryAsset('/pwa-256x256.png');
  const icoBytes = await buildWindowsIcoBytes(png256);

  const browserOrderVbs = isDevProxyUrl
    ? `browsers = Array( _
  shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\\Google\\Chrome\\Application\\chrome.exe", _
  shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\\Google\\Chrome\\Application\\chrome.exe", _
  localAppData & "\\Google\\Chrome\\Application\\chrome.exe", _
  shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\\Microsoft\\Edge\\Application\\msedge.exe", _
  shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\\Microsoft\\Edge\\Application\\msedge.exe", _
  localAppData & "\\Microsoft\\Edge\\Application\\msedge.exe", _
  shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" _
)`
    : `browsers = Array( _
  shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\\Microsoft\\Edge\\Application\\msedge.exe", _
  shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\\Microsoft\\Edge\\Application\\msedge.exe", _
  localAppData & "\\Microsoft\\Edge\\Application\\msedge.exe", _
  shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\\Google\\Chrome\\Application\\chrome.exe", _
  shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\\Google\\Chrome\\Application\\chrome.exe", _
  localAppData & "\\Google\\Chrome\\Application\\chrome.exe", _
  shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" _
)`;

  const vbsLauncher = `' Lanceur Windows (fenetre dediee sans barre navigateur)
Option Explicit
Dim shell, fso, localAppData, profileDir, appUrl, browsers, b, cmd, extraArgs
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

appUrl = "${appUrl}"
localAppData = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
profileDir = localAppData & "\\CabinetDrSaraBchi-Win\\Profile"
extraArgs = ${
    isDevProxyUrl
      ? `"--no-first-run --no-default-browser-check --disable-features=msEdgeSidebarV2 --window-size=1440,900"`
      : `"--user-data-dir=""" & profileDir & """ --no-first-run --no-default-browser-check --disable-features=msEdgeSidebarV2 --window-size=1440,900"`
  }

${browserOrderVbs}

For Each b In browsers
  If fso.FileExists(b) Then
    cmd = """" & b & """ --app=""" & appUrl & """ " & extraArgs
    shell.Run cmd, 1, False
    WScript.Quit
  End If
Next

shell.Run """" & appUrl & """", 1, False
`;

  const vbsFallbackInstaller = `' Installateur de secours Windows (sans PowerShell)
Option Explicit
Dim shell, fso, sourceDir, localAppData, installDir, vbsSrc, icoSrc, vbsDst, icoDst
Dim browsers, b, browserExe, desktopPath, programsPath, startDir, linkPaths, targetPath, shortcut
Dim appUrl, profileDir, launchArgs

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

sourceDir = fso.GetParentFolderName(WScript.ScriptFullName)
localAppData = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
installDir = localAppData & "\\CabinetDrSaraBchi-Win"
If Not fso.FolderExists(installDir) Then fso.CreateFolder(installDir)

vbsSrc = sourceDir & "\\Lancer Gestion de cabinet dentaire Dr. Sara Bchi.vbs"
icoSrc = sourceDir & "\\Cabinet-Dr-Sara-Bchi.ico"
vbsDst = installDir & "\\Lancer Gestion de cabinet dentaire Dr. Sara Bchi.vbs"
icoDst = installDir & "\\Cabinet-Dr-Sara-Bchi.ico"

If Not fso.FileExists(icoSrc) Or Not fso.FileExists(vbsSrc) Then
  MsgBox "Extrayez d'abord tout le dossier ZIP (Clic droit -> Extraire tout...) avant de lancer Installer sur Windows.", 48, "Dr. Sara Bchi"
  WScript.Quit 1
End If

fso.CopyFile vbsSrc, vbsDst, True
fso.CopyFile icoSrc, icoDst, True

appUrl = "${appUrl}"
profileDir = installDir & "\\Profile"
${browserOrderVbs}

browserExe = ""
For Each b In browsers
  If fso.FileExists(b) Then
    browserExe = b
    Exit For
  End If
Next

launchArgs = ${
    isDevProxyUrl
      ? `"--app=""" & appUrl & """ --no-first-run --no-default-browser-check --disable-features=msEdgeSidebarV2 --window-size=1440,900"`
      : `"--app=""" & appUrl & """ --user-data-dir=""" & profileDir & """ --no-first-run --no-default-browser-check --disable-features=msEdgeSidebarV2 --window-size=1440,900"`
  }

desktopPath = shell.SpecialFolders("Desktop")
programsPath = shell.SpecialFolders("Programs")
startDir = programsPath & "\\Gestion de cabinet dentaire Dr. Sara Bchi"
If Not fso.FolderExists(startDir) Then fso.CreateFolder(startDir)

linkPaths = Array( _
  desktopPath & "\\Gestion de cabinet dentaire Dr. Sara Bchi.lnk", _
  startDir & "\\Gestion de cabinet dentaire Dr. Sara Bchi.lnk" _
)

For Each targetPath In linkPaths
  On Error Resume Next
  Set shortcut = shell.CreateShortcut(targetPath)
  If browserExe <> "" Then
    shortcut.TargetPath = browserExe
    shortcut.Arguments = launchArgs
  Else
    shortcut.TargetPath = "wscript.exe"
    shortcut.Arguments = """" & vbsDst & """"
  End If
  shortcut.WorkingDirectory = installDir
  shortcut.IconLocation = icoDst & ",0"
  shortcut.Description = "Gestion de cabinet dentaire Dr. Sara Bchi"
  shortcut.Save
  On Error GoTo 0
Next

If browserExe <> "" Then
  shell.Run """" & browserExe & """ " & launchArgs, 1, False
Else
  shell.Run "wscript.exe """ & vbsDst & """", 1, False
End If
`;

  const browserRootsPs = isDevProxyUrl
    ? `$RelativeBrowsers = @(
  'Google\\Chrome\\Application\\chrome.exe',
  'Microsoft\\Edge\\Application\\msedge.exe',
  'BraveSoftware\\Brave-Browser\\Application\\brave.exe'
)`
    : `$RelativeBrowsers = @(
  'Microsoft\\Edge\\Application\\msedge.exe',
  'Google\\Chrome\\Application\\chrome.exe',
  'BraveSoftware\\Brave-Browser\\Application\\brave.exe'
)`;

  const psInstaller = `$ErrorActionPreference = 'Continue'
$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BaseLocal = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE 'AppData\\Local' }
$InstallDir = Join-Path $BaseLocal 'CabinetDrSaraBchi-Win'
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$VbsSrc = Join-Path $SourceDir 'Lancer Gestion de cabinet dentaire Dr. Sara Bchi.vbs'
$IcoSrc = Join-Path $SourceDir 'Cabinet-Dr-Sara-Bchi.ico'
$VbsDst = Join-Path $InstallDir 'Lancer Gestion de cabinet dentaire Dr. Sara Bchi.vbs'
$IcoDst = Join-Path $InstallDir 'Cabinet-Dr-Sara-Bchi.ico'

if (-not (Test-Path $IcoSrc) -or -not (Test-Path $VbsSrc)) {
  Write-Host "Extrayez d'abord tout le dossier ZIP (Clic droit -> Extraire tout...) avant de lancer Installer sur Windows.bat." -ForegroundColor Yellow
  exit 1
}

try { Get-ChildItem -Path $SourceDir | Unblock-File -ErrorAction SilentlyContinue } catch {}
Copy-Item -Path $VbsSrc -Destination $VbsDst -Force
Copy-Item -Path $IcoSrc -Destination $IcoDst -Force
try { Unblock-File -Path $VbsDst -ErrorAction SilentlyContinue } catch {}

$AppUrl = '${appUrl}'
$ProfileDir = Join-Path $InstallDir 'Profile'

$Roots = @($env:ProgramFiles, \${env:ProgramFiles(x86)}, $BaseLocal) | Where-Object { $_ -and (Test-Path $_) }
${browserRootsPs}
$BrowserExe = $null
foreach ($rel in $RelativeBrowsers) {
  foreach ($root in $Roots) {
    $candidate = Join-Path $root $rel
    if (Test-Path $candidate) {
      $BrowserExe = $candidate
      break
    }
  }
  if ($BrowserExe) { break }
}

$Wsh = New-Object -ComObject WScript.Shell
$DesktopDir = [Environment]::GetFolderPath('Desktop')
if (-not $DesktopDir) { $DesktopDir = $Wsh.SpecialFolders('Desktop') }
if (-not $DesktopDir) { $DesktopDir = Join-Path $env:USERPROFILE 'Desktop' }

$ProgramsDir = [Environment]::GetFolderPath('Programs')
if (-not $ProgramsDir) { $ProgramsDir = $Wsh.SpecialFolders('Programs') }

$ShortcutTargets = @()
if ($DesktopDir -and (Test-Path $DesktopDir)) {
  $ShortcutTargets += (Join-Path $DesktopDir 'Gestion de cabinet dentaire Dr. Sara Bchi.lnk')
}
if ($ProgramsDir -and (Test-Path $ProgramsDir)) {
  $StartMenuDir = Join-Path $ProgramsDir 'Gestion de cabinet dentaire Dr. Sara Bchi'
  New-Item -ItemType Directory -Force -Path $StartMenuDir -ErrorAction SilentlyContinue | Out-Null
  if (Test-Path $StartMenuDir) {
    $ShortcutTargets += (Join-Path $StartMenuDir 'Gestion de cabinet dentaire Dr. Sara Bchi.lnk')
  }
}

$LaunchArgs = ${
    isDevProxyUrl
      ? `'"--app=' + $AppUrl + '" --no-first-run --no-default-browser-check --disable-features=msEdgeSidebarV2 --window-size=1440,900'`
      : `'"--app=' + $AppUrl + '" "--user-data-dir=' + $ProfileDir + '" --no-first-run --no-default-browser-check --disable-features=msEdgeSidebarV2 --window-size=1440,900'`
  }

$CreatedCount = 0
foreach ($TargetLink in $ShortcutTargets) {
  try {
    $Shortcut = $Wsh.CreateShortcut($TargetLink)
    if ($BrowserExe) {
      $Shortcut.TargetPath = $BrowserExe
      $Shortcut.Arguments = $LaunchArgs
    } else {
      $Shortcut.TargetPath = 'wscript.exe'
      $Shortcut.Arguments = '"' + $VbsDst + '"'
    }
    $Shortcut.WorkingDirectory = $InstallDir
    $Shortcut.IconLocation = $IcoDst + ',0'
    $Shortcut.Description = 'Gestion de cabinet dentaire Dr. Sara Bchi'
    $Shortcut.Save()
    $CreatedCount++
  } catch {
    Write-Host ("Avertissement raccourci (" + $TargetLink + ") : " + $_.Exception.Message) -ForegroundColor Yellow
  }
}

if ($CreatedCount -eq 0) {
  exit 2
}

Write-Host 'Gestion de cabinet dentaire Dr. Sara Bchi installe sur le Bureau et dans le Menu Demarrer !' -ForegroundColor Green
if ($BrowserExe) {
  Start-Process -FilePath $BrowserExe -ArgumentList $LaunchArgs
} else {
  Start-Process 'wscript.exe' -ArgumentList ('"' + $VbsDst + '"')
}
`;

  // Pure ASCII + CRLF so cmd.exe parses cleanly across all Windows locales
  const batInstaller = `@echo off
setlocal
if not exist "%~dp0ressources\\Cabinet-Dr-Sara-Bchi.ico" (
  echo.
  echo [ATTENTION] Extrayez d'abord tout le fichier ZIP ^(Clic droit -^> Extraire tout...^) avant de lancer cet installateur.
  echo.
  pause
  exit /b 1
)
echo Installation de Gestion de cabinet dentaire Dr. Sara Bchi sur Windows...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ressources\\Installer-Cabinet-Dr-Sara-Bchi.ps1"
if not errorlevel 1 exit /b 0
echo.
echo Passage au mode d'installation alternatif Windows...
wscript.exe //NoLogo "%~dp0ressources\\Installer-Secours.vbs"
if not errorlevel 1 exit /b 0
echo.
echo [ERREUR] Windows a bloque l'installation automatique.
echo Double-cliquez sur "ressources\\Lancer Gestion de cabinet dentaire Dr. Sara Bchi.vbs"
echo ou installez depuis Chrome / Edge : menu -> Installer la page en tant qu'application.
echo.
pause
exit /b 1
`;

  const readmeWin = `Gestion de cabinet dentaire Dr. Sara Bchi (Windows 10 / 11)
==================================================================

METHODE 1 (Recommandee, sans blocage SmartScreen) — Chrome ou Microsoft Edge :
1. Ouvrez l'adresse du cabinet dans Google Chrome ou Microsoft Edge :
   ${appUrl}
2. Cliquez sur l'icone d'installation dans la barre d'adresse (en haut a droite)
   ou via le menu :
   - Chrome : ⋮ -> Caster, enregistrer et partager -> Installer la page en tant qu'application...
   - Edge   : ⋯ -> Applications -> Installer ce site en tant qu'application

METHODE 2 — Paquet ZIP (1 double-clic) :
1. Faites un clic droit sur ce fichier ZIP -> "Extraire tout..."
   (Ne lancez pas le fichier directement a l'interieur du ZIP !)
2. Ouvrez le dossier extrait et double-cliquez sur :
   "Installer sur Windows.bat"
   (NE cliquez pas sur le fichier .ico dans le sous-dossier ressources : ce n'est que l'image du logo !)
   (Si Windows SmartScreen affiche un avertissement : "Informations complementaires" -> "Executer quand meme").
3. Un raccourci "Gestion de cabinet dentaire Dr. Sara Bchi" est cree sur votre Bureau et Menu Demarrer.

URL liee : ${appUrl}

AUTONOMIE & HORS LIGNE :
- La base de donnees Firebase & le cache hors ligne (100 Mo IndexedDB) sont independants de Google AI Studio.
- Pour ne jamais dependre d'une URL d'apercu AI Studio, liez le logiciel a votre adresse permanente Firebase Hosting (ex: https://gen-lang-client-0256158545.web.app) ou utilisez l'installateur natif Tauri (.exe / .msi) via PACKAGING-NATIF-OFFLINE.md.
`;

  const blob = buildZipBlob([
    {
      name: 'Cabinet-Dr-Sara-Bchi-Windows/Installer sur Windows.bat',
      data: toWindowsText(batInstaller),
    },
    {
      name: 'Cabinet-Dr-Sara-Bchi-Windows/LISEZ-MOI-WINDOWS.txt',
      data: toWindowsText(readmeWin),
    },
    {
      name: 'Cabinet-Dr-Sara-Bchi-Windows/ressources/Cabinet-Dr-Sara-Bchi.ico',
      data: icoBytes,
    },
    {
      name: 'Cabinet-Dr-Sara-Bchi-Windows/ressources/Lancer Gestion de cabinet dentaire Dr. Sara Bchi.vbs',
      data: toWindowsText(vbsLauncher),
    },
    {
      name: 'Cabinet-Dr-Sara-Bchi-Windows/ressources/Installer-Secours.vbs',
      data: toWindowsText(vbsFallbackInstaller),
    },
    {
      name: 'Cabinet-Dr-Sara-Bchi-Windows/ressources/Installer-Cabinet-Dr-Sara-Bchi.ps1',
      data: toWindowsText(psInstaller, true),
    },
  ]);

  triggerBlobDownload(blob, 'Cabinet-Dr-Sara-Bchi-Windows.zip');
}

export async function downloadMacAppPackage(rawOrigin?: string): Promise<void> {
  const appUrl = sanitizeShellUrl(
    rawOrigin || (typeof window !== 'undefined' ? window.location.origin : '')
  );
  const isDevProxyUrl = appUrl.includes('://ais-dev-');
  const [png256, png512] = await Promise.all([
    fetchBinaryAsset('/pwa-256x256.png'),
    fetchBinaryAsset('/pwa-512x512.png'),
  ]);
  const icnsBytes = buildIcnsBytes(png256, png512);

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Gestion de cabinet dentaire Dr. Sara Bchi</string>
  <key>CFBundleDisplayName</key>
  <string>Gestion de cabinet dentaire Dr. Sara Bchi</string>
  <key>CFBundleIdentifier</key>
  <string>com.dentaflow.drsarabchi</string>
  <key>CFBundleVersion</key>
  <string>1.0.0</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleExecutable</key>
  <string>CabinetDrSaraBchi</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;

  const macExecutable = isDevProxyUrl
    ? `#!/bin/bash
APP_URL="${appUrl}"

if [ -d "/Applications/Microsoft Edge.app" ]; then
  open -na "/Applications/Microsoft Edge.app" --args --app="$APP_URL" --no-first-run --no-default-browser-check --new-window
elif [ -d "/Applications/Google Chrome.app" ]; then
  open -na "/Applications/Google Chrome.app" --args --app="$APP_URL" --no-first-run --no-default-browser-check --new-window
elif [ -d "/Applications/Brave Browser.app" ]; then
  open -na "/Applications/Brave Browser.app" --args --app="$APP_URL" --no-first-run --no-default-browser-check --new-window
elif [ -d "/Applications/Safari.app" ]; then
  open -a Safari "$APP_URL"
else
  open "$APP_URL"
fi
`
    : `#!/bin/bash
APP_URL="${appUrl}"
PROFILE_DIR="$HOME/Library/Application Support/CabinetDrSaraBchi-Mac"

if [ -d "/Applications/Microsoft Edge.app" ]; then
  open -na "/Applications/Microsoft Edge.app" --args --app="$APP_URL" --user-data-dir="$PROFILE_DIR/Edge" --no-first-run --no-default-browser-check --new-window
elif [ -d "/Applications/Brave Browser.app" ]; then
  open -na "/Applications/Brave Browser.app" --args --app="$APP_URL" --user-data-dir="$PROFILE_DIR/Brave" --no-first-run --no-default-browser-check --new-window
elif [ -d "/Applications/Google Chrome.app" ]; then
  open -na "/Applications/Google Chrome.app" --args --app="$APP_URL" --user-data-dir="$PROFILE_DIR/Chrome" --no-first-run --no-default-browser-check --new-window
elif [ -d "/Applications/Safari.app" ]; then
  open -a Safari "$APP_URL"
else
  open "$APP_URL"
fi
`;

  const installCommand = `#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_SRC="$SCRIPT_DIR/Gestion de cabinet dentaire Dr. Sara Bchi.app"
TARGET_DIR="/Applications"
if [ ! -w "$TARGET_DIR" ]; then
  TARGET_DIR="$HOME/Applications"
  mkdir -p "$TARGET_DIR"
fi
TARGET_APP="$TARGET_DIR/Gestion de cabinet dentaire Dr. Sara Bchi.app"

echo "Installation de Gestion de cabinet dentaire Dr. Sara Bchi..."
rm -rf "$TARGET_APP"
cp -R "$APP_SRC" "$TARGET_APP"
xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
chmod +x "$TARGET_APP/Contents/MacOS/CabinetDrSaraBchi"

if [ -d "$HOME/Desktop" ]; then
  ln -sfn "$TARGET_APP" "$HOME/Desktop/Gestion de cabinet dentaire Dr. Sara Bchi.app"
fi

echo "Installation réussie dans : $TARGET_APP (et raccourci créé sur le Bureau)"
open "$TARGET_APP"
`;

  const readmeTxt = `Gestion de cabinet dentaire Dr. Sara Bchi (macOS)
======================================================

INSTALLATION DIRECTE SUR MAC (fenêtre autonome sans barre navigateur) :

Option 1 (Recommandée — 100 % Apple Safari WebKit, zéro Chrome même dans la barre des menus) :
1. Ouvrez Safari sur votre Mac et allez sur :
   ${appUrl}
2. Dans la barre des menus en haut : Fichier -> "Ajouter au Dock..."
3. L'application s'ouvre dans sa propre fenêtre macOS native avec son icône dans le Dock.

Option 2 (Installeur .app + raccourci sur le Bureau) :
1. Double-cliquez sur ce fichier ZIP s'il n'est pas déjà décompressé.
2. Si macOS bloque "Installer sur Mac.command" (développeur non identifié) :
   Ouvrez Terminal et glissez-déposez le fichier "Installer sur Mac.command" précédé de "bash ",
   ou autorisez-le dans Réglages Système -> Confidentialité et sécurité -> Ouvrir quand même.
3. L'application "Gestion de cabinet dentaire Dr. Sara Bchi.app" est copiée dans Applications,
   un raccourci est ajouté sur votre Bureau, et le logiciel démarre sans barre d'adresse.

Compatible Mac Apple Silicon (M1 / M2 / M3 / M4) & Mac Intel.
URL liée : ${appUrl}

AUTONOMIE & HORS LIGNE :
- La base Firebase, l'authentification et le cache hors ligne (100 Mo IndexedDB) fonctionnent même lorsque Google AI Studio est fermé.
- Pour un exécutable macOS Apple Silicon 100 % autonome (.app / .dmg) sans navigateur ni URL distante, compilez le conteneur Tauri v2 avec : npm run native:desktop:mac-m (ou déployez sur https://gen-lang-client-0256158545.web.app).
`;

  const blob = buildZipBlob([
    { name: 'Gestion de cabinet dentaire Dr. Sara Bchi.app/Contents/Info.plist', data: infoPlist },
    { name: 'Gestion de cabinet dentaire Dr. Sara Bchi.app/Contents/Resources/AppIcon.icns', data: icnsBytes },
    {
      name: 'Gestion de cabinet dentaire Dr. Sara Bchi.app/Contents/MacOS/CabinetDrSaraBchi',
      data: macExecutable,
      executable: true,
    },
    { name: 'Installer sur Mac.command', data: installCommand, executable: true },
    { name: 'LISEZ-MOI-MAC.txt', data: readmeTxt },
  ]);

  triggerBlobDownload(blob, 'Cabinet-Dr-Sara-Bchi-Mac.zip');
}

export async function downloadBrowserExtensionPackage(rawOrigin?: string): Promise<void> {
  const appUrl = sanitizeShellUrl(
    rawOrigin || (typeof window !== 'undefined' ? window.location.origin : '')
  );
  const [png192, png512] = await Promise.all([
    fetchBinaryAsset('/pwa-192x192.png'),
    fetchBinaryAsset('/pwa-512x512.png'),
  ]);

  const manifestJson = JSON.stringify(
    {
      manifest_version: 3,
      name: 'Gestion de cabinet dentaire Dr. Sara Bchi',
      short_name: 'Dr Sara Bchi',
      version: '1.0.0',
      description:
        'Lanceur direct en fenêtre dédiée pour Gestion de cabinet dentaire Dr. Sara Bchi.',
      action: {
        default_title: 'Ouvrir Gestion de cabinet dentaire Dr. Sara Bchi',
        default_icon: {
          '192': 'icon-192.png',
          '512': 'icon-512.png',
        },
      },
      icons: {
        '192': 'icon-192.png',
        '512': 'icon-512.png',
      },
      background: {
        service_worker: 'background.js',
      },
    },
    null,
    2
  );

  const backgroundJs = `const APP_URL = ${JSON.stringify(appUrl)};

chrome.action.onClicked.addListener(async () => {
  try {
    const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] });
    const existing = windows.find((win) =>
      (win.tabs || []).some((tab) => typeof tab.url === 'string' && tab.url.startsWith(APP_URL))
    );
    if (existing && typeof existing.id === 'number') {
      await chrome.windows.update(existing.id, { focused: true });
      return;
    }
    await chrome.windows.create({
      url: APP_URL,
      type: 'popup',
      width: 1360,
      height: 860,
    });
  } catch (_err) {
    chrome.tabs.create({ url: APP_URL });
  }
});
`;

  const installGuideTxt = `Extension Chrome / Edge / Brave pour Mac & PC — Gestion de cabinet dentaire Dr. Sara Bchi
=================================================================

1. Décompressez ce fichier ZIP dans un dossier permanent (ex: Documents/Cabinet-Dr-Sara-Bchi-Extension).
2. Ouvrez Google Chrome (ou Microsoft Edge / Brave).
3. Dans la barre d'adresse, tapez : chrome://extensions  (ou edge://extensions)
4. Activez "Mode développeur" en haut à droite.
5. Cliquez sur "Charger l'extension non empaquetée" et sélectionnez le dossier décompressé.
6. Épinglez l'icône Gestion de cabinet dentaire Dr. Sara Bchi (logo Dr. Sara Bchi) dans votre barre :
   un seul clic lance directement le logiciel dans sa fenêtre dédiée sans barre d'adresse !

URL configurée : ${appUrl}
`;

  const blob = buildZipBlob([
    { name: 'Cabinet-Dr-Sara-Bchi-Extension/manifest.json', data: manifestJson },
    { name: 'Cabinet-Dr-Sara-Bchi-Extension/background.js', data: backgroundJs },
    { name: 'Cabinet-Dr-Sara-Bchi-Extension/icon-192.png', data: png192 },
    { name: 'Cabinet-Dr-Sara-Bchi-Extension/icon-512.png', data: png512 },
    { name: 'Cabinet-Dr-Sara-Bchi-Extension/INSTALLATION-EXTENSION.txt', data: installGuideTxt },
  ]);

  triggerBlobDownload(blob, 'Cabinet-Dr-Sara-Bchi-Extension.zip');
}
