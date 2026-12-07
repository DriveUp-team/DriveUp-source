$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$jdk = if ($env:JAVA_HOME) { $env:JAVA_HOME } else { Join-Path $env:LOCALAPPDATA 'DriveUpTools/jdk17/jdk-17.0.20.1+1' }
$java = Join-Path $jdk 'bin/java.exe'
if (!(Test-Path $java)) { throw 'Set JAVA_HOME to a JDK 17 installation.' }
& $java "-Dorg.gradle.java.home=$jdk" -classpath android/gradle/wrapper/gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain -p android assembleDebug --no-daemon --console=plain @args
exit $LASTEXITCODE
