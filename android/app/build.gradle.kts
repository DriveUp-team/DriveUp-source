import java.util.Properties
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
val local = Properties().apply {
    val f=rootProject.file("local.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
local.getProperty("driveup.buildDir")?.let { layout.buildDirectory.set(file(it)) }
val apiUrl = local.getProperty("driveup.apiUrl", "http://10.0.2.2:8000").trimEnd('/')
val replayMode = local.getProperty("driveup.replay", "false") == "true"
val oauthLocalRelay = providers.gradleProperty("driveup.androidOAuthLocalRelay").orElse("false").get()=="true"
val savedRoutePreview = !oauthLocalRelay && local.getProperty("driveup.savedRoutePreview", "false") == "true"
val oauthHost = providers.gradleProperty("driveup.androidOAuthHost").orElse("").get()
val oauthOrigin = providers.gradleProperty("driveup.androidOAuthSupabaseOrigin").orElse("").get()
val oauthKey = providers.gradleProperty("driveup.androidOAuthPublishableKey").orElse("").get()
val oauthAccountBase = providers.gradleProperty("driveup.androidOAuthAccountBase").orElse("").get()
val v4Release = providers.gradleProperty("driveup.androidV4").map(String::toBooleanStrict).orElse(false).get()
val previousPreviewOrigin = providers.gradleProperty("driveup.androidPreviousPreviewOrigin")
    .orElse("").get().trimEnd('/')
val httpsOrigin = Regex("https://[a-z0-9.-]+")
require(previousPreviewOrigin.isEmpty() || (
    v4Release && previousPreviewOrigin.matches(httpsOrigin) && apiUrl.matches(httpsOrigin)
        && previousPreviewOrigin != apiUrl
)) {
    "The previous preview origin requires a V4 update with distinct HTTPS origins"
}
require(oauthHost.isEmpty() || (oauthHost.length <= 253 &&
    oauthHost.matches(Regex("(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?")))) {
    "driveup.androidOAuthHost must be a lowercase HTTPS hostname"
}
if (listOf(oauthOrigin, oauthKey, oauthAccountBase).any { it.isNotEmpty() }) {
    require((oauthHost.isNotEmpty() || oauthLocalRelay) &&
        oauthOrigin.matches(Regex("https://[a-z0-9-]+\\.supabase\\.co/?")) &&
        oauthKey.matches(Regex("sb_publishable_[A-Za-z0-9_-]+")) &&
        (oauthAccountBase.matches(Regex("https://[a-z0-9.-]+(?:/(?:account|mobile-account))?/?")) || (oauthLocalRelay && oauthAccountBase=="http://127.0.0.1:8031"))) {
        "Android OAuth requires a callback host, Supabase HTTPS origin, publishable key and HTTPS account base"
    }
}
val envFile = rootProject.file("../.env")
val fileEnv = if (envFile.exists()) envFile.readLines(Charsets.UTF_8)
    .filter { it.isNotBlank() && !it.trimStart().startsWith("#") && it.contains('=') }
    .associate { it.substringBefore('=').trim() to it.substringAfter('=').trim().removeSurrounding("\"").removeSurrounding("'") }
    else emptyMap()
val kakaoKey = (System.getenv("KAKAO_NATIVE_APP_KEY") ?: fileEnv["KAKAO_NATIVE_APP_KEY"] ?: "").trim()
require(kakaoKey.isEmpty() || kakaoKey.matches(Regex("[a-fA-F0-9]{32}"))) { "Invalid KAKAO_NATIVE_APP_KEY format in environment or .env" }
require(!apiUrl.contains('"') && !apiUrl.contains('\n')) { "Invalid API URL" }
android {
    namespace = "com.driveup.app"
    compileSdk = 36
    defaultConfig {
        minSdk = 26
        targetSdk = 36
        if (v4Release) {
            applicationId = "com.driveup.app.v4"
            val v4VersionCode = providers.gradleProperty("driveup.androidV4VersionCode")
                .orElse("40001").get().toIntOrNull()
            require(v4VersionCode != null && v4VersionCode in 40001..2_100_000_000) {
                "driveup.androidV4VersionCode must be above the distributed V4 version code 40000"
            }
            versionCode = v4VersionCode
            versionName = providers.gradleProperty("driveup.androidV4VersionName").orElse("4.0.1").get()
        } else {
            applicationId = "com.driveup.app"
            versionCode = 12
            versionName = "0.5.5-ui-handoff"
        }
        testInstrumentationRunner = "com.driveup.app.diagnostics.OfflineGuidanceInstrumentation"
        buildConfigField("boolean", "OFFLINE_GUIDANCE_PROBE", "false")
        buildConfigField("String", "API_BASE_URL", "\"$apiUrl\"")
        buildConfigField("String", "PREVIOUS_PREVIEW_ORIGIN", "\"$previousPreviewOrigin\"")
        buildConfigField("boolean", "REPLAY_MODE", replayMode.toString())
        buildConfigField("boolean", "SAVED_ROUTE_PREVIEW", "false")
        buildConfigField("boolean", "ANDROID_OAUTH_LOCAL_RELAY", "false")
        buildConfigField("String", "ANDROID_OAUTH_HOST", "\"\"")
        buildConfigField("String", "ANDROID_OAUTH_ORIGIN", "\"\"")
        buildConfigField("String", "ANDROID_OAUTH_KEY", "\"\"")
        buildConfigField("String", "ANDROID_OAUTH_ACCOUNT_BASE", "\"\"")
        manifestPlaceholders["androidOAuthHost"] = "disabled.invalid"
        manifestPlaceholders["androidOAuthEnabled"] = "false"
        manifestPlaceholders["androidOAuthLocalEnabled"] = "false"
        buildConfigField("String", "KAKAO_NATIVE_APP_KEY", "\"$kakaoKey\"")
    }
    buildFeatures { compose=true; buildConfig=true }
    buildTypes.getByName("debug") {
        buildConfigField("boolean", "SAVED_ROUTE_PREVIEW", savedRoutePreview.toString())
        if(oauthLocalRelay) {
            buildConfigField("boolean", "REPLAY_MODE", "false")
            buildConfigField("boolean", "ANDROID_OAUTH_LOCAL_RELAY", "true")
            manifestPlaceholders["androidOAuthEnabled"] = "true"
            manifestPlaceholders["androidOAuthLocalEnabled"] = "true"
        }
        if (oauthHost.isNotEmpty()) {
            buildConfigField("String", "ANDROID_OAUTH_HOST", "\"$oauthHost\"")
            manifestPlaceholders["androidOAuthHost"] = oauthHost
            manifestPlaceholders["androidOAuthEnabled"] = "true"
        }
        if (oauthOrigin.isNotEmpty()) {
            buildConfigField("String", "ANDROID_OAUTH_ORIGIN", "\"$oauthOrigin\"")
            buildConfigField("String", "ANDROID_OAUTH_KEY", "\"$oauthKey\"")
            buildConfigField("String", "ANDROID_OAUTH_ACCOUNT_BASE", "\"$oauthAccountBase\"")
        }
        // Kakao Maps v2 supplies ARM libraries only; do not select an x86 Compose ABI.
        ndk.abiFilters += listOf("arm64-v8a", "armeabi-v7a")
    }
    // Diagnostic Activity only on the local x86 emulator. The ARM-only Kakao
    // map library is excluded by this ABI; map screens are not supported here.
    buildTypes.create("probe") {
        initWith(buildTypes.getByName("debug"))
        applicationIdSuffix = ".probe"
        versionNameSuffix = "-probe"
        buildConfigField("boolean", "OFFLINE_GUIDANCE_PROBE", "true")
        buildConfigField("String", "KAKAO_NATIVE_APP_KEY", "\"\"")
        buildConfigField("String", "ANDROID_OAUTH_ORIGIN", "\"\"")
        buildConfigField("String", "ANDROID_OAUTH_KEY", "\"\"")
        buildConfigField("String", "ANDROID_OAUTH_ACCOUNT_BASE", "\"\"")
        ndk.abiFilters.clear()
        ndk.abiFilters += "x86_64"
        matchingFallbacks += "debug"
    }
    sourceSets.getByName("probe") {
        java.srcDir("src/debug/java")
        res.srcDir("src/debug/res")
        manifest.srcFile("src/probe/AndroidManifest.xml")
    }
    // The local x86 diagnostic APK tests framework/runtime behavior without the ARM map SDK.
    testBuildType = if (providers.gradleProperty("driveup.testTeamApk").orNull == "true") "debug" else "probe"
    // Standalone ARM phone diagnostics; separate install from the product app.
    buildTypes.create("phoneProbe") {
        initWith(buildTypes.getByName("debug"))
        applicationIdSuffix = ".phoneprobe"
        versionNameSuffix = "-phone-probe"
        buildConfigField("String", "KAKAO_NATIVE_APP_KEY", "\"\"")
        buildConfigField("String", "ANDROID_OAUTH_HOST", "\"\"")
        buildConfigField("String", "ANDROID_OAUTH_ORIGIN", "\"\"")
        buildConfigField("String", "ANDROID_OAUTH_KEY", "\"\"")
        buildConfigField("String", "ANDROID_OAUTH_ACCOUNT_BASE", "\"\"")
        manifestPlaceholders["androidOAuthHost"] = "disabled.invalid"
        manifestPlaceholders["androidOAuthEnabled"] = "false"
        matchingFallbacks += "debug"
    }
    sourceSets.getByName("phoneProbe") {
        java.srcDir("src/debug/java")
        res.srcDir("src/debug/res")
        manifest.srcFile("src/probe/AndroidManifest.xml")
    }
    if (savedRoutePreview) sourceSets.getByName("debug").assets.srcDir(rootProject.file("../data/private/android-route-preview"))
    testOptions.unitTests.all {
        it.systemProperty("driveup.privateStoredGuidance", rootProject.file("../data/private/stored_guidance_replay.json").absolutePath)
        it.systemProperty("driveup.privateGuidance", rootProject.file("../data/private/android_guidance_selection.json").absolutePath)
        it.systemProperty("driveup.privateSnapshots", rootProject.file("../data/private/android_route_snapshots.json").absolutePath)
    }
    compileOptions {
        sourceCompatibility=JavaVersion.VERSION_17
        targetCompatibility=JavaVersion.VERSION_17
    }
}
kotlin { jvmToolchain(17) }
dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.kakao.maps.open:android:2.15.2")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.3")
    implementation(platform("androidx.compose:compose-bom:2025.09.01"))
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.9.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    debugImplementation("androidx.compose.ui:ui-tooling")
}

val verifyBundledAndroidUi by tasks.registering {
    group = "verification"
    description = "Reject missing or root-relative web bundles before packaging an APK."
    doLast {
        val base = file("src/main/assets/ui-preview").canonicalFile
        val entry = base.resolve("index.html")
        check(entry.isFile) { "Build Android UI first: python scripts/build_android_ui.py" }
        val links = Regex("""(?:src|href)=["']([^"']+)["']""").findAll(entry.readText()).map { it.groupValues[1] }.toList()
        check(links.isNotEmpty() && links.all { link ->
            val target = base.resolve(link).canonicalFile
            !link.startsWith("/") && !link.contains(":") && target.toPath().startsWith(base.toPath()) && target.isFile
        }) { "Android UI assets must be relative and local. Run python scripts/build_android_ui.py; do not copy the web dist bundle." }
    }
}
tasks.configureEach {
    if (name in setOf("mergeDebugAssets", "mergeProbeAssets", "mergeReleaseAssets"))
        dependsOn(verifyBundledAndroidUi)
}

tasks.register("exportMemberDebugApk") {
    dependsOn("assembleDebug")
    doLast {
        check(oauthLocalRelay) { "Enable the local member OAuth relay before exporting." }
        val apk = layout.buildDirectory.file("outputs/apk/debug/app-debug.apk").get().asFile
        check(apk.isFile) { "The member debug APK was not built." }
        val destination = rootProject.file("../share/DriveUp-member-local-20261109.apk")
        apk.copyTo(destination, overwrite = true)
    }
}
