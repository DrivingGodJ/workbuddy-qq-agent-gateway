#ifndef AppVersion
  #define AppVersion "0.3.18"
#endif
#ifndef ProductId
  #define ProductId "WorkBuddyQQGateway"
#endif
#ifndef ProductName
  #define ProductName "WorkBuddy QQ Gateway"
#endif
#ifndef PayloadDir
  #define PayloadDir "..\..\dist\WorkBuddyQQGateway-win-x64"
#endif
#ifndef Destination
  #define Destination "..\..\dist"
#endif

[Setup]
AppId={#ProductId}
AppName={#ProductName}
AppVersion={#AppVersion}
AppPublisher=DrivingGodJ
AppPublisherURL=https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway
AppSupportURL=https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/issues
DefaultDirName={localappdata}\Programs\{#ProductName}
DefaultGroupName={#ProductName}
DisableProgramGroupPage=yes
UsePreviousAppDir=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.19041
UninstallFilesDir={app}\uninstall
SetupIconFile=Assets\AppIcon.ico
UninstallDisplayIcon={app}\WorkBuddyQQGateway.exe
CloseApplications=yes
RestartApplications=no
SetupLogging=yes
WizardStyle=modern
Compression=lzma2/fast
SolidCompression=yes
OutputDir={#Destination}
OutputBaseFilename=WorkBuddyQQGateway-{#AppVersion}-win-x64-setup

[Languages]
Name: "zh_cn"; MessagesFile: "compiler:Default.isl"

[LangOptions]
zh_cn.LanguageName=简体中文
zh_cn.LanguageID=$0804
zh_cn.LanguageCodePage=936
zh_cn.DialogFontName=Microsoft YaHei UI
zh_cn.DialogFontSize=9

[Messages]
zh_cn.SetupAppTitle=安装向导
zh_cn.SetupWindowTitle=%1 安装向导
zh_cn.WelcomeLabel1=欢迎使用 [name] 安装向导
zh_cn.WelcomeLabel2=应用将为当前 Windows 账户安装。真实接入 QQ 需要 Node.js 和 WSL 2 轻量容器引擎，安装后可在应用内运行配置向导。
zh_cn.SelectDirLabel3=安装程序将把 [name] 安装到以下文件夹。
zh_cn.SelectDirBrowseLabel=点击「下一步」继续。点击「浏览」选择其他位置。
zh_cn.ButtonBack=< 上一步
zh_cn.ButtonNext=下一步 >
zh_cn.ButtonInstall=安装
zh_cn.ButtonFinish=完成
zh_cn.ButtonCancel=取消
zh_cn.ButtonBrowse=浏览…
zh_cn.ReadyLabel1=安装程序已准备好在此电脑上安装 [name]。
zh_cn.FinishedLabelNoIcons=[name] 安装完毕。
zh_cn.FinishedLabel=[name] 安装完毕。
zh_cn.ConfirmUninstall=要卸载 %1 并清理卸载向导中选中的项目吗？
zh_cn.UninstallStatusLabel=正在卸载 %1，请稍候。
zh_cn.UninstalledAll=%1 已卸载。

[Files]
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#ProductName}"; Filename: "{app}\WorkBuddyQQGateway.exe"; WorkingDir: "{app}"
[InstallDelete]
Type: files; Name: "{autoprograms}\{#ProductName} 演示.lnk"
Type: files; Name: "{app}\gateway\scripts\demo-server.mjs"

[Run]
Filename: "{win}\explorer.exe"; Parameters: """{app}\WorkBuddyQQGateway.exe"""; WorkingDir: "{app}"; Description: "启动 WorkBuddy QQ Gateway"; Flags: nowait postinstall skipifsilent

[Code]
var
  SelectedComponents: Integer;

procedure CleanupQqWslCrashDumps;
var
  CrashDir: String;
  DirRec, FindRec: TFindRec;
begin
  CrashDir := ExpandConstant('{localappdata}\Temp\wsl-crashes');
  if not DirExists(CrashDir) then exit;
  if FindFirst(CrashDir, DirRec) then begin
    try
      if (DirRec.Attributes and FILE_ATTRIBUTE_REPARSE_POINT) <> 0 then exit;
    finally
      FindClose(DirRec);
    end;
  end else
    exit;

  if FindFirst(CrashDir + '\wsl-crash-*-_opt_QQ_qq-*.dmp', FindRec) then begin
    try
      repeat
        if (FindRec.Attributes and (FILE_ATTRIBUTE_DIRECTORY or FILE_ATTRIBUTE_REPARSE_POINT)) = 0 then
          DeleteFile(CrashDir + '\' + FindRec.Name);
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end;
end;

function InitializeSetup: Boolean;
begin
  CleanupQqWslCrashDumps;
  Result := True;
end;

function ReadCleanupError(const FileName, Fallback: String): String;
var
  Lines: TArrayOfString;
begin
  Result := Fallback;
  if LoadStringsFromFile(FileName, Lines) and (GetArrayLength(Lines) > 0) then begin
    if Lines[0] <> '' then
      Result := Lines[0];
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  AppExe, ErrorFile: String;
  ExitCode: Integer;
begin
  Result := '';
  AppExe := ExpandConstant('{app}\WorkBuddyQQGateway.exe');
  if FileExists(ExpandConstant('{app}\uninstall\unins000.exe')) and FileExists(AppExe) then begin
    ErrorFile := ExpandConstant('{tmp}\workbuddy-stop.txt');
    if not Exec(AppExe, '--stop-for-maintenance "' + ErrorFile + '"',
      ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ExitCode) or (ExitCode <> 0) then
      Result := ReadCleanupError(ErrorFile, '请退出系统托盘中的 WorkBuddy QQ Gateway，再重新安装。');
  end;
end;

function InitializeUninstall: Boolean;
var
  AppExe: String;
  ExitCode: Integer;
begin
  SelectedComponents := 0;
  if UninstallSilent then begin
    Result := True;
    exit;
  end;
  Result := False;
  AppExe := ExpandConstant('{app}\WorkBuddyQQGateway.exe');
  if not FileExists(AppExe) then begin
    Result := True;
    exit;
  end;
  if not Exec(AppExe, '--choose-uninstall-options', ExpandConstant('{app}'), SW_SHOWNORMAL, ewWaitUntilTerminated, ExitCode) then begin
    MsgBox('无法打开卸载选项。请修复安装后再试，或仅移除程序文件。', mbError, MB_OK);
    exit;
  end;
  if ExitCode = 10 then exit;
  if (ExitCode < 32) or (ExitCode > 159) then begin
    MsgBox('卸载选项窗口意外退出。请修复安装后再试。', mbError, MB_OK);
    exit;
  end;
  SelectedComponents := ExitCode - 32;
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  AppExe, ErrorFile, Parameters: String;
  ExitCode: Integer;
begin
  if CurUninstallStep <> usAppMutexCheck then exit;
  AppExe := ExpandConstant('{app}\WorkBuddyQQGateway.exe');
  if not FileExists(AppExe) then exit;
  ErrorFile := ExpandConstant('{tmp}\workbuddy-uninstall.txt');
  Parameters := '--apply-uninstall-options ' + IntToStr(SelectedComponents) + ' "' + ErrorFile + '"';
  if not Exec(AppExe, Parameters, ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ExitCode) or (ExitCode <> 0) then
    RaiseException(ReadCleanupError(ErrorFile, '无法完成所选项目的清理。请关闭网关后重试。'));
end;
