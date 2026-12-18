$ErrorActionPreference = 'Stop'
$ledgerRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$appFolder = Join-Path $ledgerRoot 'release\ProductLedger-win32-x64'
$executable = Join-Path $appFolder '商品账单.exe'
if (-not (Test-Path -LiteralPath $executable)) { throw '尚未生成桌面软件，请先完成桌面打包。' }
$desktopFolder = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktopFolder '商品账单.lnk'
$shortcutShell = New-Object -ComObject WScript.Shell
if (Test-Path -LiteralPath $shortcutPath) {
    $existingShortcut = $shortcutShell.CreateShortcut($shortcutPath)
    if (-not $existingShortcut.TargetPath.StartsWith($ledgerRoot, [StringComparison]::OrdinalIgnoreCase)) {
        $shortcutPath = Join-Path $desktopFolder '商品账单（桌面版）.lnk'
        if (Test-Path -LiteralPath $shortcutPath) { throw '桌面已存在同名的其他快捷方式，请换一个名称。' }
    }
}
$shortcut = $shortcutShell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $executable
$shortcut.WorkingDirectory = $appFolder
$shortcut.IconLocation = "$executable,0"
$shortcut.Description = '商品账单：双击打开，关闭窗口即退出'
$shortcut.WindowStyle = 1
$shortcut.Save()
Write-Output $shortcutPath
