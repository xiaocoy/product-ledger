param([switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
$ledgerRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$ledgerData = Join-Path $ledgerRoot 'data'
$ledgerUrl = 'http://127.0.0.1:4318/dashboard'

function Test-LedgerRunning {
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:4318/api/health' -TimeoutSec 2
        return ($health.ok -eq $true -and $health.app -eq 'product-ledger')
    } catch { return $false }
}

try {
    if (-not (Test-LedgerRunning)) {
        $candidateNodes = @('C:\Program Files\nodejs\node.exe')
        $foundNode = Get-Command node.exe -ErrorAction SilentlyContinue
        if ($foundNode) { $candidateNodes += $foundNode.Source }
        $runtimePackages = Get-ChildItem -LiteralPath 'C:\Program Files\WindowsApps' -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'OpenAI.CodexPrimaryRuntime.*' }
        foreach ($runtimePackage in $runtimePackages) {
            $candidateNodes += Join-Path $runtimePackage.FullName 'dependencies\node\bin\node.exe'
        }
        $nodeExecutable = $null
        foreach ($candidateNode in ($candidateNodes | Select-Object -Unique)) {
            if (Test-Path -LiteralPath $candidateNode) {
                $version = & $candidateNode --version
                if ($version -match '^v(\d+)\.' -and [int]$Matches[1] -ge 24) {
                    $nodeExecutable = $candidateNode
                    break
                }
            }
        }
        if (-not $nodeExecutable) { throw '未找到 Node.js 24 或更新版本，请先安装 Node.js 24 LTS。' }
        if (-not (Test-Path -LiteralPath (Join-Path $ledgerRoot 'dist\index.html'))) { throw '页面尚未构建，请在项目目录运行 npm install 和 npm run build。' }
        New-Item -ItemType Directory -Path $ledgerData -Force | Out-Null
        $env:PORT = '4318'
        $env:LEDGER_DATA_DIR = $ledgerData
        $ledgerEntry = Join-Path $ledgerRoot 'server\index.mjs'
        $ledgerProcess = Start-Process -FilePath $nodeExecutable -ArgumentList @('--disable-warning=ExperimentalWarning', ('"' + $ledgerEntry + '"')) -WorkingDirectory $ledgerRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $ledgerData 'server.log') -RedirectStandardError (Join-Path $ledgerData 'server-error.log') -PassThru
        $ledgerProcess.Id | Set-Content -LiteralPath (Join-Path $ledgerData 'server.pid') -Encoding ascii
        $started = $false
        for ($attempt = 0; $attempt -lt 40; $attempt++) {
            Start-Sleep -Milliseconds 250
            if (Test-LedgerRunning) { $started = $true; break }
            if ($ledgerProcess.HasExited) { break }
        }
        if (-not $started) { throw '启动失败，请查看 data\server-error.log。端口 4318 可能被占用。' }
    }
    if (-not $NoBrowser) { Start-Process $ledgerUrl }
    Write-Output $ledgerUrl
} catch {
    if ($NoBrowser) { throw }
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, '商品账单启动提示') | Out-Null
    exit 1
}
