# Windows PowerShell. Use the main window process IDs, not renderer IDs.
param(
    [int]$AppId,
    [int]$CompareId,
    [ValidateRange(1, 120)][int]$Samples = 12,
    [ValidateRange(1, 60)][int]$Interval = 5
)
$ErrorActionPreference = 'Stop'
if (!$AppId) {
    $roots = @(Get-Process LiveChanger | Where-Object MainWindowHandle -ne 0)
    if ($roots.Count -ne 1) { throw 'Specify -AppId for the LiveChanger window.' }
    $AppId = $roots[0].Id
}
$apps = @($AppId)
if ($CompareId) { $apps += $CompareId }
$cores = [Environment]::ProcessorCount
foreach ($app in $apps) {
    $p = Get-Process -Id $app
    Write-Verbose "$app $($p.ProcessName) $($p.ProductVersion), $cores logical processors"
}

function Snapshot {
    $all = @{}
    foreach ($p in Get-CimInstance Win32_PerfRawData_PerfProc_Process) {
        if ($p.IDProcess) { $all[[int]$p.IDProcess] = $p }
    }
    $gpu = @{}
    try {
        foreach ($g in Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUEngine) {
            if ($g.Name -match '^pid_(\d+)_(.+)$') {
                $id = [int]$Matches[1]
                if (!$gpu[$id]) { $gpu[$id] = @{} }
                $gpu[$id][$Matches[2]] = $g
            }
        }
    } catch { Write-Verbose 'GPU counters unavailable' }
    $trees = @{}
    foreach ($root in $apps) {
        if (!$all[$root]) { throw "Process $root exited" }
        $tree = @{ $root = $all[$root] }
        do {
            $count = $tree.Count
            foreach ($child in $all.Values) {
                $parent = $tree[[int]$child.CreatingProcessID]
                if ($parent -and $parent.ElapsedTime -le $child.ElapsedTime) {
                    $tree[[int]$child.IDProcess] = $child
                }
            }
        } while ($tree.Count -gt $count)
        $trees[$root] = $tree
    }
    @{ trees = $trees; gpu = $gpu }
}

$before = Snapshot
for ($n = 1; $n -le $Samples; $n++) {
    Start-Sleep -Seconds $Interval
    $after = Snapshot
    foreach ($root in $apps) {
        $tree = $after.trees[$root]
        $previous = $before.trees[$root]
        if ($previous[$root].ElapsedTime -ne $tree[$root].ElapsedTime) { throw "Process $root restarted" }
        $engines = @{}
        $cpu = $memory = $matched = 0
        foreach ($id in $tree.Keys) {
            $a = $previous[$id]
            $b = $tree[$id]
            $memory += $b.WorkingSetPrivate
            if (!$a -or $a.ElapsedTime -ne $b.ElapsedTime) { continue }
            $matched++
            $cpu += 100.0 * ($b.PercentProcessorTime - $a.PercentProcessorTime) / ($b.Timestamp_Sys100NS - $a.Timestamp_Sys100NS) / $cores
            if (!$before.gpu[$id]) { continue }
            foreach ($key in $after.gpu[$id].Keys) {
                $x = $before.gpu[$id][$key]
                $y = $after.gpu[$id][$key]
                if ($x -and $y.RunningTime -ge $x.RunningTime -and $y.Timestamp_Sys100NS -gt $x.Timestamp_Sys100NS) {
                    $engines[$key] += 100.0 * ($y.RunningTime - $x.RunningTime) / ($y.Timestamp_Sys100NS - $x.Timestamp_Sys100NS)
                }
            }
        }
        [pscustomobject]@{
            Sample = $n
            Root = $root
            Processes = $tree.Count
            Stable = ($matched -eq $tree.Count -and $matched -eq $previous.Count)
            CPUPercent = [Math]::Round($cpu, 3)
            GPUPercent = $(if ($engines.Count) { [Math]::Round(($engines.Values | Measure-Object -Maximum).Maximum, 3) })
            PrivateMiB = [Math]::Round($memory / 1MB, 1)
            RootMiB = [Math]::Round($tree[$root].WorkingSetPrivate / 1MB, 1)
        }
    }
    $before = $after
}
