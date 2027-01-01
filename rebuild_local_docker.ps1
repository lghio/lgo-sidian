[CmdletBinding()]
param(
    [switch]$UseCache,
    [switch]$FrontendOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-DockerCommand {
    param([Parameter(Mandatory)][string[]]$Arguments)

    & docker @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Docker command failed with exit code ${LASTEXITCODE}: docker $($Arguments -join ' ')"
    }
}

function Assert-OnnxOcrStatus {
    param([Parameter(Mandatory)][string]$Port)

    $token = $env:LGO_SIDIAN_TOKEN
    if ([string]::IsNullOrWhiteSpace($token) -and -not [string]::IsNullOrWhiteSpace($env:LGO_SIDIAN_TOKENS)) {
        $token = ($env:LGO_SIDIAN_TOKENS -split ',')[0].Trim()
    }
    $headers = @{}
    if (-not [string]::IsNullOrWhiteSpace($token)) {
        $headers.Authorization = "Bearer $($token.Trim())"
    }

    try {
        $status = Invoke-RestMethod -Uri "http://localhost:$Port/api/ocr/status" -Headers $headers -TimeoutSec 15 -ErrorAction Stop
    } catch {
        $response = $_.Exception.Response
        $statusCode = $null
        if ($null -ne $response -and $null -ne $response.PSObject.Properties['StatusCode']) {
            $statusCode = $response.StatusCode
        } elseif ($null -ne $_.Exception.PSObject.Properties['StatusCode']) {
            $statusCode = $_.Exception.StatusCode
        }
        if ($null -ne $statusCode -and [int]$statusCode -eq 401 -and [string]::IsNullOrWhiteSpace($token)) {
            throw 'OCR status requires authentication. Set a disposable LGO_SIDIAN_TOKEN or LGO_SIDIAN_TOKENS in this process environment, then retry; no token was read from a file or logged.'
        }
        throw 'OCR ONNX was requested, but GET /api/ocr/status failed. Check the local service, authentication and OCR configuration.'
    }

    $engineProperty = if ($null -ne $status) { $status.PSObject.Properties['engine'] } else { $null }
    $engine = if ($null -ne $engineProperty) { $engineProperty.Value } else { $null }
    $hasReason = $null -ne $status -and $null -ne $status.PSObject.Properties['reason']
    if ($engine -cne 'onnx' -or $hasReason) {
        throw "OCR ONNX validation failed: engine must be 'onnx' and 'reason' must be absent. Check the local models and runtime."
    }
    $languagesProperty = $status.PSObject.Properties['languages']
    if ($null -ne $languagesProperty) {
        $languages = @($languagesProperty.Value)
        if ($languages -notcontains 'en' -or $languages -notcontains 'fr') {
            throw "OCR ONNX validation failed: languages must include 'en' and 'fr' when provided."
        }
    }
    Write-Host 'OCR ONNX status ok (engine=onnx, reason absent; languages validated when provided).'
}

Push-Location -LiteralPath $PSScriptRoot
try {
    $composeFile = Join-Path $PSScriptRoot 'docker-compose.yml'
    if (-not (Test-Path -LiteralPath $composeFile -PathType Leaf)) {
        throw "Local Compose file not found: $composeFile"
    }
    Get-Command docker -ErrorAction Stop | Out-Null

    Write-Host 'Checking Docker Engine and Compose...'
    Invoke-DockerCommand -Arguments @('version', '--format', '{{.Server.Version}}')
    Invoke-DockerCommand -Arguments @('compose', 'version')

    $compose = @('compose', '-f', $composeFile)
    $hostVault = if ($env:LGO_SIDIAN_HOST_VAULT) { $env:LGO_SIDIAN_HOST_VAULT } else { './vault' }
    if ($hostVault -ne './vault' -and -not (Test-Path -LiteralPath $hostVault)) {
        Write-Warning "Configured vault folder does not exist yet: $hostVault"
    }
    Write-Host "Host vault folder: $hostVault -> /app/vault"
    $services = @('app', 'frontend')
    if ($FrontendOnly) {
        $services = @('frontend')
    }
    $buildArguments = $compose + @('build')
    if (-not $UseCache) {
        $buildArguments += '--no-cache'
    }
    Write-Host "Building local LGO Sidian services: $($services -join ', ')"
    Invoke-DockerCommand -Arguments ($buildArguments + $services)

    Write-Host "Starting local LGO Sidian services: $($services -join ', ')"
    $startArguments = $compose + @('up', '-d')
    if ($FrontendOnly) {
        $startArguments += '--no-deps'
    }
    Invoke-DockerCommand -Arguments ($startArguments + $services)
    Invoke-DockerCommand -Arguments ($compose + @('ps', '--all'))

    $containerIds = @(Invoke-DockerCommand -Arguments ($compose + @('ps', '--all', '--quiet', 'app', 'frontend')))
    if ($containerIds.Count -ne 2) {
        throw 'Both app and frontend containers must exist, including in frontend-only mode.'
    }
    foreach ($containerId in $containerIds) {
        $state = & docker inspect --format '{{.State.Status}}' $containerId
        if ($LASTEXITCODE -ne 0 -or $state -ne 'running') {
            throw "Container $containerId is not running (state: $state)."
        }
    }

    $port = if ($env:LGO_SIDIAN_PORT) { $env:LGO_SIDIAN_PORT } else { '3038' }
    $ready = $false
    $lastError = ''
    for ($attempt = 1; $attempt -le 8; $attempt++) {
        try {
            $page = Invoke-WebRequest -Uri "http://localhost:$port/" -UseBasicParsing -TimeoutSec 15
            $health = Invoke-RestMethod -Uri "http://localhost:$port/api/health" -TimeoutSec 15
            if ($page.StatusCode -ne 200 -or $health.status -ne 'ok' -or $health.service -ne 'lgo-sidian') {
                throw 'Unexpected frontend or API health response.'
            }
            $ready = $true
            break
        } catch {
            $lastError = $_.Exception.Message
            Write-Warning "Readiness attempt $attempt/8 failed: $lastError"
            if ($attempt -lt 8) {
                Start-Sleep -Seconds 2
            }
        }
    }
    if (-not $ready) {
        throw "LGO Sidian did not become ready at http://localhost:$port. Last error: $lastError"
    }
    if (-not $FrontendOnly -and [string]::Equals($env:LGO_SIDIAN_OCR_ONNX, 'true', [System.StringComparison]::Ordinal)) {
        Assert-OnnxOcrStatus -Port $port
    }

    Write-Host ''
    Write-Host "LGO Sidian is ready at http://localhost:$port (frontend HTTP 200, API health ok)."
    Write-Host 'Data volumes and unrelated services were not removed.'
} finally {
    Pop-Location
}
