$ErrorActionPreference="Stop"
Set-Location $PSScriptRoot
$csc="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$tag=(Get-Content -LiteralPath ..\VERSION -Raw).Trim()
if ($tag -cnotmatch '^v(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$') { throw "Expected v1.0 style version" }
$numeric=$tag.Substring(1)+".0.0"
New-Item -ItemType Directory -Force build | Out-Null
@"
[assembly: System.Reflection.AssemblyVersion("$numeric")]
[assembly: System.Reflection.AssemblyFileVersion("$numeric")]
[assembly: System.Reflection.AssemblyInformationalVersion("$tag")]
"@ | Set-Content -LiteralPath build\Version.cs -Encoding ascii
(Get-Content app.manifest -Raw -Encoding UTF8) -replace 'assemblyIdentity version="[^"]+"',('assemblyIdentity version="'+$numeric+'"') | Set-Content build\desktop.manifest -Encoding UTF8
$flags=@('/nologo','/target:winexe','/platform:x64','/optimize+','/win32icon:desktop.ico','/codepage:65001')
& $csc @flags /win32manifest:build\desktop.manifest /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll '/out:TeXAnnotator.exe' Desktop.cs Updates.cs build\Version.cs
if ($LASTEXITCODE) {throw "Build failed"}

& $csc @flags /r:System.dll /r:System.Windows.Forms.dll '/out:..\TeXAnnotator.exe' Start.cs build\Version.cs
if ($LASTEXITCODE) {throw "Launcher build failed"}
