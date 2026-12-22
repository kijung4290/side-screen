# 가상 모니터 드라이버 설치·제거 (관리자 권한으로 실행)
# 종료 코드: 0 성공, 3010 다시 시작 필요, 20 파일 확인 실패, 21 장치 등록 실패, 22 드라이버 설치 실패, 23 기타 오류
param(
  [ValidateSet('install','uninstall')][string]$Action = 'install',
  [string]$SettingsFile,
  [string]$AppExe
)
$ErrorActionPreference = 'Stop'
$HardwareId = 'Root\MttVDD'
$RuleName = 'SideScreen iPad'
$Marker = 'HKLM:\SOFTWARE\SideScreen'
$log = Join-Path $env:ProgramData 'SideScreen-driver.log'
function Log($m) { "$(Get-Date -Format s) $m" | Out-File -FilePath $log -Append -Encoding utf8 }
function Get-VddDevice {
  @(Get-PnpDevice -Class Display -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains $HardwareId })
}

try {
  if ($Action -eq 'uninstall') {
    # 다른 프로그램이 먼저 설치한 드라이버는 지우지 않는다
    $ours = (Get-ItemProperty $Marker -ErrorAction SilentlyContinue).InstalledDriver -eq 1
    if ($ours) {
      foreach ($d in Get-VddDevice) {
        $inf = (Get-PnpDeviceProperty -InstanceId $d.InstanceId -KeyName DEVPKEY_Device_DriverInfPath).Data
        & pnputil.exe /remove-device $d.InstanceId | Out-Null
        Log "remove-device $($d.InstanceId) $LASTEXITCODE"
        if ($inf -match '^oem\d+\.inf$') { & pnputil.exe /delete-driver $inf /uninstall | Out-Null; Log "delete-driver $inf $LASTEXITCODE" }
      }
      Remove-Item $Marker -Recurse -Force
    }
    Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    exit 0
  }

  # 1) 배포 파일이 원본 그대로인지 확인
  $expected = @{
    'MttVDD.cat' = 'EE3501E3120210E16CF198B57CAC55B23F4AD41A58F597199D99C47D6A5F5AC8'
    'MttVDD.dll' = 'B0E39E6EA01171F1DCA7B047D09100400F40883CE6A4FE1B37EB80AC095D7828'
    'MttVDD.inf' = '2CB2BBF71A3174BC37E5E12BE245EB8B767B6B3AAC0AB2B36DA55CCC61F943B9'
  }
  foreach ($name in $expected.Keys) {
    if ((Get-FileHash (Join-Path $PSScriptRoot $name) -Algorithm SHA256).Hash -ne $expected[$name]) { Log "hash mismatch $name"; exit 20 }
  }
  if ((Get-AuthenticodeSignature (Join-Path $PSScriptRoot 'MttVDD.cat')).Status -ne 'Valid') { Log 'bad signature'; exit 20 }

  # 2) 아이패드 해상도 목록. 드라이버는 시작할 때만 이 파일을 읽는다.
  $dir = 'C:\VirtualDisplayDriver'
  $custom = (Get-ItemProperty 'HKLM:\SOFTWARE\MikeTheTech\VirtualDisplayDriver' -ErrorAction SilentlyContinue).VDDPATH
  if ($custom) { $dir = $custom }
  New-Item -ItemType Directory -Force $dir | Out-Null
  $target = Join-Path $dir 'vdd_settings.xml'
  if ((Test-Path $target) -and -not (Select-String -Path $target -SimpleMatch 'side-screen' -Quiet)) {
    Copy-Item $target "$target.before-side-screen" -Force
  }
  Copy-Item $SettingsFile $target -Force

  # 3) 같은 네트워크에서 이 앱으로 들어오는 연결만 허용
  Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  if ($AppExe) {
    New-NetFirewallRule -DisplayName $RuleName -Direction Inbound -Action Allow -Program $AppExe -RemoteAddress LocalSubnet -Profile Any | Out-Null
  }

  # 4) 장치 만들고 드라이버 연결
  # PowerShell 5.1은 결과가 하나면 배열을 풀어 버리므로 @()로 다시 감싼다
  $existing = @(Get-VddDevice)
  if ($existing.Count -gt 0) {
    if ((Get-ItemProperty $Marker -ErrorAction SilentlyContinue).InstalledDriver -eq 1) {
      foreach ($d in ($existing | Select-Object -Skip 1)) { & pnputil.exe /remove-device $d.InstanceId | Out-Null; Log "remove duplicate $($d.InstanceId) $LASTEXITCODE" }
      $existing = @($existing[0])
    }
    foreach ($d in $existing) {
      & pnputil.exe /restart-device $d.InstanceId | Out-Null
      Log "restart-device $LASTEXITCODE"
      if ($LASTEXITCODE -eq 3010) { exit 3010 }
      if ($LASTEXITCODE -ne 0) { exit 24 }
    }
    exit 0
  }
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class RootDevice {
  [StructLayout(LayoutKind.Sequential)] struct DevInfo { public int Size; public Guid Class; public int Inst; public IntPtr Reserved; }
  [DllImport("setupapi.dll", SetLastError=true)] static extern IntPtr SetupDiCreateDeviceInfoList(ref Guid cls, IntPtr hwnd);
  [DllImport("setupapi.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool SetupDiCreateDeviceInfoW(IntPtr set, string name, ref Guid cls, string desc, IntPtr hwnd, int flags, ref DevInfo data);
  [DllImport("setupapi.dll", SetLastError=true)] static extern bool SetupDiSetDeviceRegistryPropertyW(IntPtr set, ref DevInfo data, int prop, byte[] buf, int size);
  [DllImport("setupapi.dll", SetLastError=true)] static extern bool SetupDiCallClassInstaller(int fn, IntPtr set, ref DevInfo data);
  [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
  [DllImport("newdev.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool UpdateDriverForPlugAndPlayDevicesW(IntPtr hwnd, string hwid, string inf, int flags, out bool reboot);
  static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  public static void Create(string hwid) {
    Guid cls = new Guid("4D36E968-E325-11CE-BFC1-08002BE10318");
    IntPtr set = SetupDiCreateDeviceInfoList(ref cls, IntPtr.Zero);
    if (set == new IntPtr(-1)) Check(false);
    try {
      DevInfo d = new DevInfo(); d.Size = Marshal.SizeOf(typeof(DevInfo));
      Check(SetupDiCreateDeviceInfoW(set, "Display", ref cls, null, IntPtr.Zero, 1, ref d));
      byte[] id = Encoding.Unicode.GetBytes(hwid + "\0\0");
      Check(SetupDiSetDeviceRegistryPropertyW(set, ref d, 1, id, id.Length));
      Check(SetupDiCallClassInstaller(0x19, set, ref d));
    } finally { SetupDiDestroyDeviceInfoList(set); }
  }
  public static bool Update(string hwid, string inf) {
    bool reboot; Check(UpdateDriverForPlugAndPlayDevicesW(IntPtr.Zero, hwid, inf, 1, out reboot)); return reboot;
  }
}
'@
  try { [RootDevice]::Create($HardwareId) } catch { Log "create: $_"; exit 21 }
  try { $reboot = [RootDevice]::Update($HardwareId, (Join-Path $PSScriptRoot 'MttVDD.inf')) }
  catch {
    Log "update: $_"
    foreach ($d in Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains $HardwareId }) { & pnputil.exe /remove-device $d.InstanceId | Out-Null }
    exit 22
  }
  New-Item $Marker -Force | Out-Null
  New-ItemProperty $Marker -Name InstalledDriver -Value 1 -PropertyType DWord -Force | Out-Null
  Log 'installed'
  if ($reboot) { exit 3010 }
  exit 0
} catch {
  Log "error: $_"
  exit 23
}
