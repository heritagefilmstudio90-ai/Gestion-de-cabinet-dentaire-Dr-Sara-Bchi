# Plan de Déploiement Multi-Plateforme & Indépendance Totale (Hors Google AI Studio)
**Logiciel :** Gestion de cabinet dentaire Dr. Sara Bchi  
**Plateformes cibles :** iOS (iPhone / iPad) · Android · Windows 10/11 (`.exe` / `.msi`) · Mac Apple Silicon version M1/M2/M3/M4 (`.app` / `.dmg`)

---

## 1. Pourquoi le logiciel continue à fonctionner même si Google AI Studio est fermé

1. **Base de données & Authentification indépendantes (`gen-lang-client-0256158545`)** :
   - Les postes du cabinet et les téléphones dialoguent **directement** avec Google Cloud Firebase (`firestore.googleapis.com` et `identitytoolkit.googleapis.com`), **jamais** à travers Google AI Studio.
   - Si Google AI Studio est fermé, la base clinique, les comptes staff et la synchronisation temps réel continuent sans interruption.
2. **Cache Hors Ligne 100 Mo (`IndexedDB`) + Service Worker (`csv` inclus)** :
   - `src/lib/firebase.ts` active `persistentLocalCache` (100 Mo). En cas de coupure Internet, les modifications restent consultables et modifiables puis se synchronisent automatiquement au retour du réseau.
   - `vite.config.ts` pré-cache l'interface et les **11 archives CSV** dans le Service Worker pour démarrer hors ligne.
3. **Apps Natives Embarquées (Tauri v2 Desktop & Capacitor Mobile)** :
   - Le dossier `/dist` est **copié à l'intérieur** des installateurs Windows (`.exe`/`.msi`), Mac version M (`.app`/`.dmg`), Android (`.apk`/`.aab`) et iOS (`.ipa`). Aucune URL `ais-dev-...` ou `ais-pre-...` n'est nécessaire au démarrage.
4. **URL Backend API optionnelle configurable** :
   - Les PDF, impressions A4, appels `tel:`, liens `sms:` et WhatsApp `wa.me` fonctionnent **sans serveur Express**.
   - Si vous utilisez la passerelle serveur Twilio / Meta Cloud API, vous pouvez renseigner une URL serveur autonome dans *Paramètres → Diagnostic Réseau → URL Serveur API Backend autonome* (ou via `VITE_API_BASE_URL`).

---

## 2. Étape 0 (Recommandée) : Déploiement Web Autonome Permanent (Hors AI Studio)

Ce projet contient déjà `firebase.json` et `.firebaserc` configurés pour votre projet `gen-lang-client-0256158545`.

```bash
# 1. Compiler l'application complète (/dist)
npm install
npm run build

# 2. Se connecter à Firebase (1 seule fois)
npx firebase-tools login

# 3. Déployer le site permanent + les règles de sécurité Firestore
npx firebase-tools deploy --only hosting,firestore:rules
```

- **Adresse permanente obtenue :** `https://gen-lang-client-0256158545.web.app` (et `.firebaseapp.com`).
- Cette URL reste active 24h/24 **même si Google AI Studio est fermé**.
- *(Optionnel pour SMS Twilio / Meta Webhook 24h/24)* : déployez `server.ts` sur **Google Cloud Run** (`gcloud run deploy dentaflow-api --source . --region europe-west1 --allow-unauthenticated`) puis collez son URL dans *Paramètres → Diagnostic Réseau → URL Serveur API Backend autonome*.

### Domaines à autoriser dans Firebase Authentication (1 seule fois)
Dans **Console Firebase → Authentication → Settings → Authorized domains**, vérifiez la présence de :
- `gen-lang-client-0256158545.web.app` & `gen-lang-client-0256158545.firebaseapp.com`
- `tauri.localhost` *(Windows Tauri)*
- `localhost` *(Capacitor Android/iOS & dev local)*

---

## 3. Plan de Déploiement Mobile — iOS & Android

### Option A — Déploiement Instantané PWA (Sans App Store / Play Store, 2 minutes)
Utilisez l'adresse permanente `https://gen-lang-client-0256158545.web.app` (jamais `ais-dev-...`) :
- **iOS (iPhone / iPad) :** Ouvrir dans **Safari** → bouton **Partager** → **Sur l'écran d'accueil** → **Ajouter**.
- **Android :** Ouvrir dans **Google Chrome** → menu **⋮** → **Installer l'application**.

### Option B — Application Native Installable (`.apk`/`.aab` Android & `.ipa` iOS via Capacitor)

#### Prérequis
- **Android :** Android Studio (SDK 34+, JDK 17).
- **iOS :** Un Mac avec **Xcode 15+**, CocoaPods (`brew install cocoapods`) et un compte Apple Developer.

#### 1) Préparer & synchroniser le projet mobile
```bash
# Optionnel : si vous avez un serveur API Cloud Run pour Twilio/Meta
# echo 'VITE_API_BASE_URL="https://votre-api-cloud-run.run.app"' > .env.local

npm install
npm run native:mobile
```
*(Sur Windows pour Android uniquement : `npm run native:mobile:win`)*

#### 2) Permissions natives à vérifier (après `cap add`)
- **Android :** fusionner `native-packaging/capacitor/android-permissions.xml` dans `native-packaging/capacitor/android/app/src/main/AndroidManifest.xml` (caméra scanner documents + réseau).
- **iOS :** fusionner `native-packaging/capacitor/ios-info-plist-keys.xml` dans `native-packaging/capacitor/ios/App/App/Info.plist` (`NSCameraUsageDescription`, `NSPhotoLibraryUsageDescription`, `NSPhotoLibraryAddUsageDescription`).

#### 3) Compiler & distribuer sur Android
```bash
npm --prefix native-packaging/capacitor run cap:open:android
```
Dans **Android Studio** :
- **Installation directe sur tablettes/téléphones du cabinet :** *Build → Build Bundle(s) / APK(s) → Build APK(s)* → installez le fichier `.apk` généré.
- **Google Play Store :** *Build → Generate Signed Bundle / APK → Android App Bundle (`.aab`)*.

#### 4) Compiler & distribuer sur iOS (sur Mac uniquement)
```bash
npm --prefix native-packaging/capacitor run cap:open:ios
```
Dans **Xcode** :
1. Sélectionnez la cible **App → Signing & Capabilities**, choisissez votre *Team* Apple Developer et l'identifiant `ma.dentaflow.pro`.
2. **Test / Installation directe sur iPhone/iPad :** branchez l'appareil en USB et cliquez sur **Run (▶)**, ou **Product → Archive → Distribute App → Ad Hoc / Enterprise** pour générer le `.ipa`.
3. **TestFlight / App Store :** **Product → Archive → Distribute App → App Store Connect**.

---

## 4. Plan de Déploiement Desktop — Windows & Mac version M (Apple Silicon)

### A. Logiciel Installable Windows 10 / 11 (`.exe` / `.msi`)
Sur un PC Windows équipé de **Node.js 20+**, **Rust** (`https://rustup.rs`) et **Visual Studio C++ Build Tools** :
```powershell
npm install
npm run native:desktop:win
```
**Installateurs générés (100 % hors ligne, aucun navigateur requis) :**
- `native-packaging/tauri/target/release/bundle/nsis/Gestion de cabinet dentaire Dr. Sara Bchi_1.0.0_x64-setup.exe`
- `native-packaging/tauri/target/release/bundle/msi/Gestion de cabinet dentaire Dr. Sara Bchi_1.0.0_x64_en-US.msi`

*(Alternative rapide sans compilation : ouvrir `https://gen-lang-client-0256158545.web.app` dans Edge/Chrome → Installer l'application, ou utiliser le bouton « Installer Desktop / Mobile » dans l'application.)*

---

### B. Logiciel Installable Mac version M1 / M2 / M3 / M4 (`.app` / `.dmg`)
Sur un Mac Apple Silicon équipé de **Xcode Command Line Tools** (`xcode-select --install`), **Node.js 20+** et **Rust** (`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`) :

1. **Build natif dédié Mac Apple Silicon (M1 / M2 / M3 / M4 — ARM64) :**
```bash
npm install
npm run native:desktop:mac-m
```
**Fichiers générés :**
- `native-packaging/tauri/target/aarch64-apple-darwin/release/bundle/macos/Gestion de cabinet dentaire Dr. Sara Bchi.app`
- `native-packaging/tauri/target/aarch64-apple-darwin/release/bundle/dmg/Gestion de cabinet dentaire Dr. Sara Bchi_1.0.0_aarch64.dmg`

2. **Build Mac Universel (Apple Silicon M1–M4 + Mac Intel dans un seul `.dmg`) :**
```bash
npm run native:desktop:mac-universal
```
**Fichier généré :**
- `native-packaging/tauri/target/universal-apple-darwin/release/bundle/dmg/Gestion de cabinet dentaire Dr. Sara Bchi_1.0.0_universal.dmg`

3. **Installation sur les Mac du cabinet :**
   - Ouvrez le `.dmg` et glissez **Gestion de cabinet dentaire Dr. Sara Bchi.app** dans **Applications**.
   - Pour une diffusion interne sans notarisation Apple Payante, si macOS Gatekeeper affiche « développeur non identifié » : exécutez une seule fois dans Terminal :
     ```bash
     xattr -dr com.apple.quarantine "/Applications/Gestion de cabinet dentaire Dr. Sara Bchi.app"
     ```
   - *(Alternative instantanée macOS 100 % Apple)* : ouvrez `https://gen-lang-client-0256158545.web.app` dans **Safari** → menu **Fichier → Ajouter au Dock…**.

---

## 5. Vérification & Commandes de Contrôle

```bash
# Vérifier la cohérence TypeScript, ESLint, Firestore Rules, données CSV et config native
npm run verify
npm run native:check
```
