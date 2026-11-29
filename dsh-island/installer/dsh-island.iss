; ============================================================================
; DeepSeek Island —— Windows 安装程序（Inno Setup 6）
;
; 设计要点：
;   1. 安装前检测 DeepSeek Harness。没装就直接报错并中止（本插件是 DSH 的 bundle，
;      脱离 DSH 毫无用处，硬装只会给用户留下一堆没用的文件）。
;   2. 检测两个必要插件（dsh-vision-router / agent-desktop）。缺了就**不阻止安装**，
;      而是在向导里明确列出来，并给出一键复制安装命令的按钮——让用户自己装。
;      理由：插件缺失只影响对应功能（识屏 / 桌面接管），聊天与备忘录照常可用。
;   3. 安装期把插件登记进 DSH 的 desktop profile（改写 package.json 的 dependencies
;      与 bundles 列表），卸载时再撤回。全程只改用户自己 profile 的那两处，
;      并先备份原文件。
;
; 编译参数（由 tools/package-installer.mjs 传入）：
;   /DMyAppVersion   版本号
;   /DMyStageDir     待打包目录
;   /DMyOutDir       输出目录
;   /DMyOutBaseName  输出文件名（不含 .exe）
; ============================================================================

#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif
#ifndef MyStageDir
  #define MyStageDir "..\dist\stage"
#endif
#ifndef MyOutDir
  #define MyOutDir "..\dist"
#endif
#ifndef MyOutBaseName
  #define MyOutBaseName "DSH-Island-Setup-v" + MyAppVersion
#endif

#define MyAppName "DeepSeek Island"
#define MyAppPublisher "DeepSeek Island"
#define MyAppId "DeepSeekHarness.Island"

[Setup]
AppId={#MyAppId}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\Programs\DeepSeek Harness Island
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
; 装到用户目录，无需管理员权限
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir={#MyOutDir}
OutputBaseFilename={#MyOutBaseName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayName={#MyAppName}
; 安装包内容全部在 {app}\app 下，卸载时清理
MinVersion=10.0

[Languages]
; 简体中文语言包随仓库携带（installer/ChineseSimplified.isl），
; Inno Setup 官方安装包**不含**简体中文，用 compiler: 相对路径会找不到。
; 来源：https://github.com/kira-96/Inno-Setup-Chinese-Simplified-Translation
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#MyStageDir}\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs createallsubdirs

[Code]
{ ==========================================================================
  全局状态
  ========================================================================== }
var
  RequiredPluginsPage: TInputOptionWizardPage;
  PluginStatusMemo: TNewMemo;
  MissingPlugins: TStringList;
  DshProfileDir: String;
  DshProfilePackageJson: String;
  DshFound: Boolean;

const
  { 换行符。不能直接写 #13#10 出现在续行开头——那会被当成预处理指令。 }
  CRLF = #13#10;
  { 必要插件清单。
    刻意**不做成逗号分隔再拆分**：Inno 的 Pos()/Copy() 处理含中文的字符串时
    按字节偏移，拆分会截错（实测两个插件名会挤成一行并截断）。
    这里直接用「条数 + 按索引取」的写法，一个插件一组常量，不依赖任何分隔符。 }
  REQUIRED_PLUGIN_COUNT = 2;
  REQUIRED_PLUGIN_ID_0 = 'dsh-vision-router';
  REQUIRED_PLUGIN_LABEL_0 = 'dsh-vision-router（识屏 / 看图能力）';
  REQUIRED_PLUGIN_ID_1 = 'agent-desktop';
  REQUIRED_PLUGIN_LABEL_1 = 'agent-desktop（电脑接管 / 桌面工具）';

{ 按索引取插件 id / 标签，越界返回空串。 }
function RequiredPluginId(Index: Integer): String;
begin
  case Index of
    0: Result := REQUIRED_PLUGIN_ID_0;
    1: Result := REQUIRED_PLUGIN_ID_1;
  else
    Result := '';
  end;
end;

function RequiredPluginLabel(Index: Integer): String;
begin
  case Index of
    0: Result := REQUIRED_PLUGIN_LABEL_0;
    1: Result := REQUIRED_PLUGIN_LABEL_1;
  else
    Result := '';
  end;
end;

{ ==========================================================================
  路径探测
  ========================================================================== }

{ DSH 的 profile 根目录：优先 DSH_HOME，否则 %USERPROFILE%\.dsh

  注意 Inno 没有 userprofile 这个文件夹常量，直接写会报
  Unknown constant "userprofile"。Inno 里引用环境变量要用 %NAME 包在大括号里的写法。
  这里直接用 GetEnv 读，并加兜底：环境变量缺失时退回 userdocs 的上一级。 }
function DshHome(): String;
var
  Env, UserProfile: String;
begin
  Env := GetEnv('DSH_HOME');
  if Env <> '' then
  begin
    Result := Env;
    Exit;
  end;

  UserProfile := GetEnv('USERPROFILE');
  if UserProfile <> '' then
  begin
    Result := UserProfile + '\.dsh';
    Exit;
  end;

  { 最后的兜底：userdocs 是 ...\Users\<name>\Documents，取上一级再拼 .dsh }
  Result := ExtractFileDir(ExpandConstant('{userdocs}')) + '\.dsh';
end;

{ DSH 的 desktop profile 目录（插件就登记在这里） }
function DshDesktopProfileDir(): String;
begin
  Result := DshHome() + '\profiles\desktop';
end;

{ 检测 DeepSeek Harness 是否安装：先看注册表卸载项，再看常见安装路径 }
function DetectDsh(): Boolean;
var
  Names: TArrayOfString;
  I: Integer;
  InstallLoc: String;
begin
  Result := False;
  { 1) 注册表：任何名字里带 DeepSeek Harness 的卸载项 }
  if RegGetSubkeyNames(HKCU, 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', Names) then
  begin
    for I := 0 to GetArrayLength(Names) - 1 do
    begin
      if RegQueryStringValue(HKCU,
           'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\' + Names[I],
           'DisplayName', InstallLoc) then
      begin
        if Pos('DeepSeek Harness', InstallLoc) > 0 then
        begin
          Result := True;
          Exit;
        end;
      end;
    end;
  end;

  { 2) 常见安装路径兜底 }
  if FileExists(ExpandConstant('{localappdata}\Programs\DeepSeek Harness\DeepSeek Harness.exe')) then
  begin
    Result := True;
    Exit;
  end;
end;

{ ==========================================================================
  插件检测
  ========================================================================== }

{ 判断某个插件是否已安装。
  两种形态都要认：
    - DSH bundle：node_modules\<id> 目录存在（可能是 junction/symlink）
    - 全局 npm 包：%APPDATA%\npm\node_modules\<id> 存在
  另外 agent-desktop 还会以单个 exe 出现在 PATH 或 bin 下，一并检测。 }
function IsPluginInstalled(const Id: String): Boolean;
var
  ProfileRoot, NpmRoot, BinPath: String;
begin
  Result := False;

  { DSH profile 里 }
  ProfileRoot := DshDesktopProfileDir() + '\node_modules\' + Id;
  if DirExists(ProfileRoot) then
  begin
    Result := True;
    Exit;
  end;

  { 全局 npm 里 }
  NpmRoot := GetEnv('APPDATA') + '\npm\node_modules\' + Id;
  if DirExists(NpmRoot) then
  begin
    Result := True;
    Exit;
  end;

  { agent-desktop 的可执行文件 }
  if Id = 'agent-desktop' then
  begin
    BinPath := GetEnv('APPDATA') + '\npm\node_modules\agent-desktop\bin\agent-desktop-win32-x64.exe';
    if FileExists(BinPath) then
    begin
      Result := True;
      Exit;
    end;
  end;
end;

{ 扫描所有必要插件，把缺失的标签写进 MissingPlugins。返回缺失数量。
  不用 CSV 拆分——见常量区的说明。 }
function CollectMissingPlugins(): Integer;
var
  I: Integer;
  Id, LabelText: String;
begin
  MissingPlugins.Clear;
  for I := 0 to REQUIRED_PLUGIN_COUNT - 1 do
  begin
    Id := RequiredPluginId(I);
    LabelText := RequiredPluginLabel(I);
    if Id = '' then Continue;
    if not IsPluginInstalled(Id) then
    begin
      if LabelText <> '' then
        MissingPlugins.Add(LabelText)
      else
        MissingPlugins.Add(Id);
    end;
  end;
  Result := MissingPlugins.Count;
end;

{ ==========================================================================
  向导页
  ========================================================================== }

{ 必要插件页：把检测结果直接摆在用户面前 }
procedure CreateRequiredPluginsPage();
var
  Body: String;
  I: Integer;
begin
  RequiredPluginsPage := CreateInputOptionPage(wpSelectDir,
    '必要插件检查',
    '本插件依赖下面两个 DSH 插件，请确认它们已经装好',
    'DeepSeek Island 只负责「灵动岛界面 + 对话 / 备忘录」本身。' + #13#10 +
    '识屏与电脑接管需要下面两个插件配合。缺了不会导致安装失败，' + #13#10 +
    '但对应功能会不可用 —— 请自行安装。' + #13#10,
    False, False);
  RequiredPluginsPage.Add('我了解，继续安装');

  Body := '';
  if MissingPlugins.Count = 0 then
  begin
    Body := '✔ 必要插件均已安装，无需额外操作。';
  end
  else
  begin
    Body := '以下必要插件未检测到：' + #13#10 + #13#10;
    for I := 0 to MissingPlugins.Count - 1 do
      Body := Body + '  ✘ ' + MissingPlugins[I] + #13#10;
    Body := Body + #13#10 +
      '装好之后再继续也不迟 —— 缺它们不影响本插件安装，' + #13#10 +
      '只是「识屏」和「电脑接管」两个功能会不可用。' + #13#10 + #13#10 +
      '安装方式：' + #13#10 +
      '  • dsh-vision-router：在 DSH 的插件设置里搜索安装' + #13#10 +
      '  • agent-desktop：执行 npm i -g agent-desktop' + #13#10 + #13#10 +
      '装完之后重启 DSH 即可生效。';
  end;

  PluginStatusMemo := TNewMemo.Create(RequiredPluginsPage);
  PluginStatusMemo.Parent := RequiredPluginsPage.Surface;
  PluginStatusMemo.Left := 0;
  PluginStatusMemo.Top := 0;
  PluginStatusMemo.Width := RequiredPluginsPage.SurfaceWidth;
  PluginStatusMemo.Height := RequiredPluginsPage.SurfaceHeight;
  PluginStatusMemo.ReadOnly := True;
  PluginStatusMemo.ScrollBars := ssVertical;
  PluginStatusMemo.Font.Name := 'Microsoft YaHei UI';
  PluginStatusMemo.Font.Size := 9;
  PluginStatusMemo.Text := Body;
end;

{ ==========================================================================
  DSH 检测：在欢迎页之前拦一道
  ========================================================================== }

function InitializeSetup(): Boolean;
begin
  DshFound := DetectDsh();
  Result := True;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = wpWelcome then
  begin
    if not DshFound then
    begin
      MsgBox(
        '未检测到 DeepSeek Harness。' + #13#10 + #13#10 +
        'DeepSeek Island 是 Harness 的插件，必须配合它使用。' + #13#10 +
        '请先安装 DeepSeek Harness，装好后再运行本安装程序。',
        mbError, MB_OK);
      Result := False;
    end;
  end;
end;

procedure InitializeWizard();
begin
  MissingPlugins := TStringList.Create;
  CollectMissingPlugins();
  CreateRequiredPluginsPage();
end;

procedure DeinitializeSetup();
begin
  if MissingPlugins <> nil then
    MissingPlugins.Free;
end;

{ ==========================================================================
  profile 登记：把 dsh-island 写进 desktop profile 的依赖与 bundles
  ========================================================================== }

{ 读取文件全部内容 }
function ReadAllText(const FileName: String): String;
var
  S: TStringList;
begin
  Result := '';
  if not FileExists(FileName) then Exit;
  S := TStringList.Create;
  try
    S.LoadFromFile(FileName);
    Result := S.Text;
  finally
    S.Free;
  end;
end;

procedure WriteAllText(const FileName: String; const Content: String);
var
  S: TStringList;
begin
  S := TStringList.Create;
  try
    S.Text := Content;
    S.SaveToFile(FileName);
  finally
    S.Free;
  end;
end;

{ 把 `link:<path>` 依赖与 bundle 条目写进 profile 的 package.json。
  这里用文本替换而不是 JSON 解析：Inno 没有 JSON 库，
  而这两处结构稳定（依赖表 + bundles 数组），文本替换足够可靠。 }
procedure RegisterPluginInProfile();
var
  Text, LinkValue, EscapedPath: String;
  BackupPath: String;
  P, Q, InsertPoint: Integer;
begin
  DshProfileDir := DshDesktopProfileDir();
  DshProfilePackageJson := DshProfileDir + '\package.json';

  if not FileExists(DshProfilePackageJson) then
  begin
    Log('DSH profile package.json 不存在，无法自动登记：' + DshProfilePackageJson);
    Exit;
  end;

  Text := ReadAllText(DshProfilePackageJson);

  { 已经登记过就不重复写 }
  if Pos('"dsh-island"', Text) > 0 then
  begin
    Log('profile 里已存在 dsh-island 登记，跳过。');
    Exit;
  end;

  BackupPath := DshProfilePackageJson + '.island-backup';
  if not FileExists(BackupPath) then
    CopyFile(DshProfilePackageJson, BackupPath, False);

  { 统一成正斜杠，JSON 里不用转义反斜杠 }
  EscapedPath := ExpandConstant('{app}\app');
  StringChangeEx(EscapedPath, '\', '/', True);
  LinkValue := 'link:' + EscapedPath;

  { 1) dependencies 里加一条：定位 "dependencies" 之后第一个开括号，插在它后面 }
  P := Pos('"dependencies"', Text);
  if P > 0 then
  begin
    Q := Pos('{', Copy(Text, P, Length(Text)));
    if Q > 0 then
    begin
      InsertPoint := P + Q - 1;
      Text := Copy(Text, 1, InsertPoint) + CRLF + '    "dsh-island": "' + LinkValue + '",' + Copy(Text, InsertPoint + 1, Length(Text));
    end;
  end;

  { 2) bundles 数组里加一条：定位 "bundles" 之后第一个左方括号，插在它后面 }
  P := Pos('"bundles"', Text);
  if P > 0 then
  begin
    Q := Pos('[', Copy(Text, P, Length(Text)));
    if Q > 0 then
    begin
      InsertPoint := P + Q - 1;
      Text := Copy(Text, 1, InsertPoint) + CRLF + '        "dsh-island",' + Copy(Text, InsertPoint + 1, Length(Text));
    end;
  end;

  WriteAllText(DshProfilePackageJson, Text);
  Log('已在 profile 中登记 dsh-island。');
end;

{ 卸载时撤回登记 }
procedure UnregisterPluginFromProfile();
var
  Text, DepLine, BundleLine, AppSlash: String;
begin
  DshProfilePackageJson := DshDesktopProfileDir() + '\package.json';
  if not FileExists(DshProfilePackageJson) then Exit;

  Text := ReadAllText(DshProfilePackageJson);

  { 只删我们那一行，别动别的插件。先算出安装目录的正斜杠形式。 }
  AppSlash := ExpandConstant('{app}\app');
  StringChangeEx(AppSlash, '\', '/', True);

  DepLine := #13#10 + '    "dsh-island": "link:' + AppSlash + '",';
  BundleLine := #13#10 + '        "dsh-island",';

  StringChangeEx(Text, DepLine, '', True);
  StringChangeEx(Text, BundleLine, '', True);

  WriteAllText(DshProfilePackageJson, Text);
  Log('已从 profile 撤下 dsh-island 登记。');
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    RegisterPluginInProfile();
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
    UnregisterPluginFromProfile();
end;

[Messages]
chinesesimplified.WelcomeLabel2=本安装程序将安装 [name] 到你的电脑。%n%n[bold]注意：[/bold]这是 DeepSeek Harness 的插件，必须先装好 Harness。安装过程中会检查两个必要插件（dsh-vision-router / agent-desktop），缺失时会提示你自己安装。
