; =====================================================================
;  Cat Music - installateur Windows (Inno Setup 6.3+ / 7)
;
;  Installe l'executable autonome CatMusic.exe (PyInstaller --onefile,
;  FFmpeg compris) : un seul fichier dans le dossier d'installation.
;
;  Ne pas compiler a la main : `python packaging/windows/build.py`
;  prepare l'exe et WebView2, puis appelle ISCC avec les bonnes valeurs
;  (/DAppVersion, /DSourceExe, ...).
; =====================================================================

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#ifndef SourceExe
  #define SourceExe "..\..\build\windows\dist\CatMusic.exe"
#endif
#ifndef RedistDir
  #define RedistDir "..\..\build\windows\redist"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\build\windows"
#endif

#define AppName "Cat Music"
#define AppExe "CatMusic.exe"
#define AppPublisher "Cat Music"
#define AppUrl "https://github.com/herobrinepft-dev/Cat-Music"
; Identifiant stable : ne jamais le changer, sinon les mises a jour
; s'installeraient a cote de l'ancienne version au lieu de la remplacer.
#define AppId "{{8F2C4B1E-6A3D-4C7E-9B5A-2D1F0E3C7A94}"

[Setup]
AppId={#AppId}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppUrl}
AppSupportURL={#AppUrl}/issues
AppUpdatesURL={#AppUrl}/releases
VersionInfoVersion={#AppVersion}
VersionInfoDescription=Installation de {#AppName}

DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
; Installation pour tous les utilisateurs (admin) ou pour soi seul, au choix
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0

OutputDir={#OutputDir}
OutputBaseFilename=CatMusic-Setup
SetupIconFile=catmusic.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
WizardStyle=modern
Compression=lzma2/ultra64
SolidCompression=yes
LZMANumBlockThreads=4

; Ferme Cat Music s'il tourne pendant une mise a jour ou une desinstallation
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
french.DesktopIcon=Créer un raccourci sur le &Bureau
french.Shortcuts=Raccourcis :
french.Uninstall=Désinstaller %1
french.InstallWebView2=Installation du moteur d'affichage Microsoft WebView2...
french.WebView2Failed=Le moteur Microsoft WebView2 n'a pas pu être installé.%n%nCat Music en a besoin pour s'afficher. Installez « Microsoft Edge WebView2 Runtime » depuis le site de Microsoft, puis relancez Cat Music.
french.RemoveData=Supprimer aussi vos données Cat Music ?%n%n%1%n%nCe dossier contient votre bibliothèque, vos playlists, vos réglages et les musiques téléchargées hors connexion.%n%nChoisissez « Non » pour les conserver (utile en cas de réinstallation).
english.DesktopIcon=Create a &desktop shortcut
english.Shortcuts=Shortcuts:
english.Uninstall=Uninstall %1
english.InstallWebView2=Installing the Microsoft WebView2 runtime...
english.WebView2Failed=Microsoft WebView2 could not be installed.%n%nCat Music needs it to display its interface. Install "Microsoft Edge WebView2 Runtime" from Microsoft's website, then start Cat Music again.
english.RemoveData=Also delete your Cat Music data?%n%n%1%n%nThis folder holds your library, playlists, settings and offline downloads.%n%nChoose "No" to keep them (useful if you reinstall).

[Tasks]
Name: "desktopicon"; Description: "{cm:DesktopIcon}"; GroupDescription: "{cm:Shortcuts}"

[Files]
Source: "{#SourceExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#RedistDir}\MicrosoftEdgeWebview2Setup.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall; Check: NeedsWebView2

[InstallDelete]
; Restes d'une ancienne version « dossier » (avant l'exe autonome)
Type: filesandordirs; Name: "{app}\_internal"
Type: filesandordirs; Name: "{app}\ffmpeg"

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Comment: "Lecteur de musique"
Name: "{group}\{cm:Uninstall,{#AppName}}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Comment: "Lecteur de musique"; Tasks: desktopicon

[Run]
Filename: "{tmp}\MicrosoftEdgeWebview2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "{cm:InstallWebView2}"; Flags: waituntilterminated; Check: NeedsWebView2
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; FFmpeg decompresse au premier lancement : simple cache, toujours retire
Type: filesandordirs; Name: "{localappdata}\CatMusic\ffmpeg"
Type: dirifempty; Name: "{localappdata}\CatMusic"
Type: dirifempty; Name: "{app}"

[Code]
const
  WebView2Key = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function WebView2Version(Root: Integer; Key: String): String;
begin
  if not RegQueryStringValue(Root, Key, 'pv', Result) then
    Result := '';
end;

{ WebView2 est present sur Windows 11 et sur la plupart des Windows 10 a jour. }
function IsWebView2Installed: Boolean;
var
  Version: String;
begin
  Version := WebView2Version(HKLM, 'SOFTWARE\WOW6432Node\' + WebView2Key);
  if (Version = '') or (Version = '0.0.0.0') then
    Version := WebView2Version(HKLM, 'SOFTWARE\' + WebView2Key);
  if (Version = '') or (Version = '0.0.0.0') then
    Version := WebView2Version(HKCU, 'Software\' + WebView2Key);
  Result := (Version <> '') and (Version <> '0.0.0.0');
end;

function NeedsWebView2: Boolean;
begin
  Result := not IsWebView2Installed;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep = ssPostInstall) and not IsWebView2Installed then
    MsgBox(CustomMessage('WebView2Failed'), mbError, MB_OK);
end;

{ A la desinstallation : proposer (sans l'imposer) d'effacer les donnees. }
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
begin
  if CurUninstallStep <> usPostUninstall then
    Exit;
  DataDir := ExpandConstant('{userappdata}\CatMusic');
  if not DirExists(DataDir) then
    Exit;
  if UninstallSilent then
    Exit;  { desinstallation silencieuse : on ne touche jamais aux donnees }
  if MsgBox(FmtMessage(CustomMessage('RemoveData'), [DataDir]),
            mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
    DelTree(DataDir, True, True, True);
end;
