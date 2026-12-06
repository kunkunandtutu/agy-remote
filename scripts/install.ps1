<#
.SYNOPSIS
    Install and register AGY Remote Sidecar (and optional emergency stop hook) for Antigravity on Windows.
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\install.ps1
    powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -BindHost 10.0.0.2 -Port 4090
#>
[CmdletBinding()]
param(
    [string]$BindHost = "",
    [int]$Port = 4090,
    [string]$Token = "",
    [switch]$NoAuth,
    [switch]$AllowAll,
    [switch]$NoHook,
    [string]$SidecarId = "agy-remote",
    [switch]$Yes
)

$ErrorActionPreference = "Stop"
$RepoDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

function Find-Python39 {
    $candidates = @()
    foreach ($cmdName in @("python", "python3", "py")) {
        $cmd = Get-Command $cmdName -ErrorAction SilentlyContinue
        if ($cmd) { $candidates += $cmd.Source }
    }
    foreach ($cand in $candidates | Select-Object -Unique) {
        try {
            $argsList = if ($cand -match "py\.exe$") { @("-3", "-c", "import sys; print(sys.executable if sys.version_info >= (3,9) else '')") } `
                        else { @("-c", "import sys; print(sys.executable if sys.version_info >= (3,9) else '')") }
            $exe = (& $cand @argsList 2>$null | Select-Object -First 1).Trim()
            if ($exe -and (Test-Path $exe)) {
                return $exe
            }
        } catch {}
    }
    return $null
}

$PythonBin = Find-Python39
if (-not $PythonBin) {
    Write-Error "Python 3.9+ is required but was not found in PATH. Please install Python 3.9+ first."
    exit 1
}
$PyVer = (& $PythonBin -c "import sys; print('.'.join(map(str, sys.version_info[:3])))").Trim()
Write-Host "[1/5] Python detected: $PythonBin (v$PyVer)"

# Detect non-loopback IPv4 addresses
$IpEntries = @()
try {
    $addrs = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
        Where-Object {
            $_.IPAddress -notmatch "^127\." -and
            $_.IPAddress -notmatch "^169\.254\." -and
            $_.PrefixOrigin -ne "WellKnown"
        } |
        Sort-Object -Property @{
            Expression = {
                $alias = ($_.InterfaceAlias + "").ToLower()
                if ($alias -match "easytier|tailscale|zerotier|wireguard|tun|wg") { 0 }
                elseif ($_.IPAddress -match "^(10\.|100\.)") { 1 }
                elseif ($_.IPAddress -match "^(172\.|192\.168\.)") { 2 }
                else { 3 }
            }
        }, IPAddress
    foreach ($a in $addrs) {
        $IpEntries += [PSCustomObject]@{ Alias = $a.InterfaceAlias; IP = $a.IPAddress }
    }
} catch {}

if (-not $BindHost) {
    if ($Yes) {
        if ($AllowAll) {
            $BindHost = "0.0.0.0"
        } elseif ($IpEntries.Count -gt 0) {
            $BindHost = $IpEntries[0].IP
        } else {
            $BindHost = "127.0.0.1"
        }
    } else {
        Write-Host ""
        Write-Host "[2/5] 选择服务端监听地址（建议选择你的个人内网组网 IP，如 EasyTier / Tailscale / WireGuard）："
        for ($i = 0; $i -lt $IpEntries.Count; $i++) {
            Write-Host ("  [{0}] {1}  ({2})" -f ($i + 1), $IpEntries[$i].IP, $IpEntries[$i].Alias)
        }
        Write-Host "  [0] 0.0.0.0 (监听全部网卡，需开启随机口令保护，适合组网 IP 会变动的情况)"
        Write-Host "  [m] 手动输入 IP 地址"
        $defaultChoice = if ($IpEntries.Count -gt 0) { "1" } else { "0" }
        $choice = Read-Host "请输入编号 [默认 $defaultChoice]"
        if ([string]::IsNullOrWhiteSpace($choice)) { $choice = $defaultChoice }

        if ($choice -eq "0") {
            $BindHost = "0.0.0.0"
            $AllowAll = $true
        } elseif ($choice -match "^[mM]$") {
            $BindHost = (Read-Host "请输入监听 IP 地址").Trim()
        } elseif ($choice -match "^\d+$" -and [int]$choice -ge 1 -and [int]$choice -le $IpEntries.Count) {
            $BindHost = $IpEntries[[int]$choice - 1].IP
        } else {
            Write-Error "无效选择: $choice"
            exit 1
        }

        $portIn = Read-Host "监听端口 [默认 $Port]"
        if (-not [string]::IsNullOrWhiteSpace($portIn)) {
            $Port = [int]$portIn
        }
    }
}

if ($BindHost -eq "0.0.0.0" -or $BindHost -eq "::") {
    $AllowAll = $true
    if ($NoAuth) {
        Write-Error "Cannot disable authentication (-NoAuth) when binding 0.0.0.0."
        exit 1
    }
}

# Access Token
if ($NoAuth) {
    $Token = ""
} elseif (-not $Token) {
    if ((-not $Yes) -and (-not $AllowAll)) {
        $authAns = Read-Host "是否开启访问口令保护（推荐，自动生成随机口令）? [Y/n]"
        if ($authAns -match "^[nN]$") {
            $NoAuth = $true
            $Token = ""
        }
    }
    if (-not $NoAuth) {
        $Token = (& $PythonBin -c "import secrets; print(secrets.token_urlsafe(24))").Trim()
    }
}

# Copy sidecar files
$ConfigDir = Join-Path $env:USERPROFILE ".gemini\config"
$SidecarDir = Join-Path $ConfigDir ("sidecars\" + $SidecarId)
$HooksDir = Join-Path $ConfigDir "hooks"
New-Item -ItemType Directory -Force -Path $SidecarDir, $HooksDir | Out-Null

Write-Host "[3/5] Installing sidecar to $SidecarDir ..."
Copy-Item -Force (Join-Path $RepoDir "server\server.py") (Join-Path $SidecarDir "server.py")
$WebDest = Join-Path $SidecarDir "web"
if (Test-Path $WebDest) { Remove-Item -Recurse -Force $WebDest }
Copy-Item -Recurse -Force (Join-Path $RepoDir "server\web") $WebDest

$SidecarJsonPath = Join-Path $SidecarDir "sidecar.json"
$AllowAllFlag = if ($AllowAll) { "1" } else { "0" }
$WriteSidecarScript = @'
import json, sys
from pathlib import Path
tpl_path, out_path, py_bin, host, port, allow_all, token, sidecar_id = sys.argv[1:9]
data = json.loads(Path(tpl_path).read_text(encoding="utf-8"))
data["command"] = py_bin
data["env"]["BOARD_SIDECAR_ID"] = sidecar_id
data["env"]["BOARD_BIND_HOST"] = host
data["env"]["BOARD_PORT"] = str(port)
data["env"]["BOARD_ALLOW_ALL_INTERFACES"] = allow_all
data["env"]["BOARD_ACCESS_TOKEN"] = token
Path(out_path).write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
'@
& $PythonBin -c $WriteSidecarScript (Join-Path $RepoDir "server\sidecar.json.template") $SidecarJsonPath $PythonBin $BindHost $Port $AllowAllFlag $Token $SidecarId

# Register in config.json
$ConfigJsonPath = Join-Path $ConfigDir "config.json"
Write-Host "[4/5] Registering sidecar in $ConfigJsonPath ..."
$MergeConfigScript = @'
import json, shutil, sys, time
from pathlib import Path
cfg_path, sidecar_id = Path(sys.argv[1]), sys.argv[2]
if cfg_path.is_file():
    bak = cfg_path.with_name(f"{cfg_path.name}.bak-{time.strftime('%Y%m%d%H%M%S')}")
    shutil.copy2(cfg_path, bak)
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
else:
    cfg = {}
sidecars = cfg.setdefault("sidecars", {})
entry = sidecars.get(sidecar_id) if isinstance(sidecars.get(sidecar_id), dict) else {}
entry["enabled"] = True
entry.setdefault("schemaVersion", 1)
sidecars[sidecar_id] = entry
cfg_path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
'@
& $PythonBin -c $MergeConfigScript $ConfigJsonPath $SidecarId

# Optional emergency stop hook
$InstallHook = -not $NoHook
if ($InstallHook -and (-not $Yes)) {
    $hookAns = Read-Host "是否同时安装「手机远程急停 + 防 ask_question 卡死」Hook（推荐）? [Y/n]"
    if ($hookAns -match "^[nN]$") { $InstallHook = $false }
}

if ($InstallHook) {
    $HookDest = Join-Path $HooksDir "agy_remote_stop_guard.py"
    Copy-Item -Force (Join-Path $RepoDir "hooks\stop_guard.py") $HookDest
    $AskHookDest = Join-Path $HooksDir "agy_remote_ask_guard.py"
    Copy-Item -Force (Join-Path $RepoDir "hooks\ask_guard.py") $AskHookDest
    $HooksJsonPath = Join-Path $ConfigDir "hooks.json"
    Write-Host "[5/5] Registering emergency stop & ask_question guard hooks in $HooksJsonPath ..."
    $MergeHookScript = @'
import json, shutil, sys, time
from pathlib import Path
hooks_path, py_bin, hook_dest, ask_hook_dest, sidecar_id = Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
if hooks_path.is_file():
    bak = hooks_path.with_name(f"{hooks_path.name}.bak-{time.strftime('%Y%m%d%H%M%S')}")
    shutil.copy2(hooks_path, bak)
    hooks = json.loads(hooks_path.read_text(encoding="utf-8"))
else:
    hooks = {}
cmd = f'"{py_bin}" "{hook_dest}" --sidecar-id "{sidecar_id}"'
hooks["agy-remote-stop"] = {
    "enabled": True,
    "PreInvocation": [{"type": "command", "command": cmd, "timeout": 5}],
    "PostInvocation": [{"type": "command", "command": cmd, "timeout": 5}],
    "Stop": [{"type": "command", "command": cmd, "timeout": 5}],
}
ask_cmd = f'"{py_bin}" "{ask_hook_dest}" --sidecar-id "{sidecar_id}"'
hooks["agy-remote-ask-guard"] = {
    "enabled": True,
    "PreInvocation": [{"type": "command", "command": ask_cmd, "timeout": 5}],
    "PreToolUse": [
        {
            "matcher": "ask_question",
            "hooks": [{"type": "command", "command": ask_cmd, "timeout": 5}],
        }
    ],
}
hooks_path.write_text(json.dumps(hooks, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
'@
    & $PythonBin -c $MergeHookScript $HooksJsonPath $PythonBin $HookDest $AskHookDest $SidecarId
} else {
    Write-Host "[5/5] Skipped lifecycle hook installation."
}

$ConnectHost = if ($BindHost -eq "0.0.0.0" -and $IpEntries.Count -gt 0) { $IpEntries[0].IP } else { $BindHost }
$HostLabel = $env:COMPUTERNAME
$PrintInfoScript = @'
import sys, urllib.parse
connect_host, port, token, host_label, bind_host, sidecar_json = sys.argv[1:7]
base_url = f"http://{connect_host}:{port}"
q = {"url": base_url, "name": host_label}
if token:
    q["token"] = token
pair_uri = "agyremote://connect?" + urllib.parse.urlencode(q)
print("")
print("============================================================")
print("  AGY Remote 安装完成！请重启 Antigravity 桌面端使其生效。")
print("============================================================")
print(f"  监听地址  : http://{bind_host}:{port}")
print(f"  访问地址  : {base_url}")
if token:
    print(f"  访问口令  : {token}")
    print(f"  浏览器直达: {base_url}/#token={urllib.parse.quote(token, safe='')}")
else:
    print("  访问口令  : 已关闭（免密访问）")
print("")
print("  Android App 一键配对串（复制到手机，打开 App 点「粘贴配对串」）：")
print(f"  {pair_uri}")
print("")
print(f"  配置文件  : {sidecar_json}")
print(f"  Windows 防火墙若拦截端口 {port}，可在管理员 PowerShell 运行：")
print(f"  New-NetFirewallRule -DisplayName 'AGY Remote' -Direction Inbound -Protocol TCP -LocalPort {port} -Action Allow")
print("============================================================")
'@
& $PythonBin -c $PrintInfoScript $ConnectHost $Port $Token $HostLabel $BindHost $SidecarJsonPath
