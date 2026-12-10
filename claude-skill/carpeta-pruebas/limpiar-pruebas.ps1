# CrazyFotos · limpieza de la carpeta de pruebas
# Borra cada archivo de "CrazyFotos Pruebas" (y sus subcarpetas) 5 minutos después de
# verlo por primera vez. Cuenta desde que aparece, no desde la fecha del archivo, porque
# al copiar una foto Windows conserva su fecha original. LEEME.txt nunca se borra.
# La ejecuta cada minuto la tarea programada "CrazyFotos - Limpiar pruebas".

$ErrorActionPreference = 'Continue'
$Box     = 'C:\Users\ADMIN\CrazyFotos Pruebas'
$State   = 'C:\Users\ADMIN\.crazyfotos\vistos.json'
$Log     = 'C:\Users\ADMIN\.crazyfotos\limpieza.log'
$MaxAge  = [TimeSpan]::FromMinutes(5)
$Keep    = @('LEEME.txt')

# Safety: only ever act inside the test folder.
if (-not (Test-Path -LiteralPath $Box -PathType Container)) { exit 0 }
$boxFull = (Resolve-Path -LiteralPath $Box).Path.TrimEnd('\') + '\'

$now = Get-Date
$seen = @{}
if (Test-Path -LiteralPath $State) {
  try { (Get-Content -LiteralPath $State -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $seen[$_.Name] = [datetime]$_.Value } } catch { $seen = @{} }
}

$next = @{}
Get-ChildItem -LiteralPath $Box -File -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object {
  $path = $_.FullName
  if (-not $path.StartsWith($boxFull, [StringComparison]::OrdinalIgnoreCase)) { return }
  if ($_.DirectoryName.TrimEnd('\') + '\' -eq $boxFull -and $Keep -contains $_.Name) { return }
  $first = if ($seen.ContainsKey($path)) { $seen[$path] } else { $now }
  if (($now - $first) -ge $MaxAge) {
    try {
      Remove-Item -LiteralPath $path -Force -ErrorAction Stop
      Add-Content -LiteralPath $Log -Value ("{0:yyyy-MM-dd HH:mm:ss}  borrado  {1}" -f $now, $path.Substring($boxFull.Length))
    } catch {
      $next[$path] = $first   # in use (e.g. being written); try again next minute
    }
  } else {
    $next[$path] = $first
  }
}

# Remove empty subfolders (deepest first), never the test folder itself.
Get-ChildItem -LiteralPath $Box -Directory -Recurse -Force -ErrorAction SilentlyContinue |
  Sort-Object { $_.FullName.Length } -Descending |
  Where-Object { -not (Get-ChildItem -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue) } |
  ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }

$out = [ordered]@{}
foreach ($k in $next.Keys) { $out[$k] = $next[$k].ToString('o') }
($out | ConvertTo-Json -Compress) | Set-Content -LiteralPath $State -Encoding UTF8

# Keep the log small.
if ((Test-Path -LiteralPath $Log) -and (Get-Item -LiteralPath $Log).Length -gt 200KB) {
  Get-Content -LiteralPath $Log -Tail 500 | Set-Content -LiteralPath $Log -Encoding UTF8
}
