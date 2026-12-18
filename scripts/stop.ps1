$ErrorActionPreference = 'Stop'
$ledgerRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$pidFile = Join-Path $ledgerRoot 'data\server.pid'
if (Test-Path -LiteralPath $pidFile) {
    $ledgerProcessId = 0
    $pidText = Get-Content -LiteralPath $pidFile -Raw
    if ([int]::TryParse($pidText.Trim(), [ref]$ledgerProcessId)) {
        try {
            $ledgerHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:4318/api/health' -TimeoutSec 2
            $ledgerProcess = Get-Process -Id $ledgerProcessId -ErrorAction SilentlyContinue
            if ($ledgerHealth.app -eq 'product-ledger' -and $ledgerHealth.pid -eq $ledgerProcessId -and $ledgerProcess.ProcessName -eq 'node') {
                # Try gentle window close first if present, then terminate (SQLite runs WAL + synchronous=FULL).
                if ($ledgerProcess.CloseMainWindow()) {
                    $null = $ledgerProcess.WaitForExit(3000)
                }
                if (-not $ledgerProcess.HasExited) {
                    Stop-Process -Id $ledgerProcessId -ErrorAction SilentlyContinue
                    $null = $ledgerProcess.WaitForExit(3000)
                }
            }
        } catch { }
    }
    Remove-Item -LiteralPath $pidFile -ErrorAction SilentlyContinue
}
