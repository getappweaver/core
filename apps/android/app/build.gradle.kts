plugins {
    id("com.android.application") version "8.7.3"
    id("org.jetbrains.kotlin.android") version "2.1.10"
}

val includeCompanion = providers.gradleProperty("appweaverCompanion").map { it == "true" }.orElse(false)
val companionAssets = rootProject.layout.projectDirectory.dir(".build-cache/companion-assets")
val launcherResources = layout.buildDirectory.dir("generated/launcher-res")
val prepareLauncherIcon by tasks.registering(Copy::class) {
    from(rootProject.file("../../web/public/favicon/android-chrome-192x192.png"))
    into(launcherResources.map { it.dir("drawable-nodpi") })
    rename { "appweaver_launcher.png" }
}

android {
    namespace = "org.appweaver.probe"
    compileSdk = 35
    buildToolsVersion = "35.0.0"
    ndkVersion = "28.2.13676358"

    defaultConfig {
        applicationId = "org.appweaver.probe"
        minSdk = 26
        targetSdk = 35
        versionCode = 22
        versionName = "0.1.21"
        manifestPlaceholders["appLabel"] = "AppWeaver FIPS Probe"
        ndk { abiFilters += "arm64-v8a" }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets.getByName("main").res.srcDir(launcherResources)

    if (includeCompanion.get()) {
        sourceSets.getByName("debug").assets.srcDir(companionAssets)
        sourceSets.getByName("release").assets.srcDir(companionAssets)
    }

    buildTypes {
        debug { versionNameSuffix = "-debug" }
        release { manifestPlaceholders["appLabel"] = "AppWeaver Android Companion" }
    }
}

tasks.named("preBuild") { dependsOn(prepareLauncherIcon) }

if (includeCompanion.get()) {
    val verifyCompanionAssets by tasks.registering {
        doLast {
            check(companionAssets.file("companion/index.html").asFile.isFile) {
                "Build the shared client before assembling the companion APK (see apps/android/DEVELOPMENT.md)."
            }
        }
    }
    tasks.named("preBuild") { dependsOn(verifyCompanionAssets) }
}

dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // ZXing Embedded uses ContextCompat and ActivityCompat for camera permissions.
    implementation("androidx.core:core:1.13.1")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
}

kotlin { jvmToolchain(17) }

androidComponents {
    beforeVariants(selector().withBuildType("release")) { it.enable = includeCompanion.get() }
    onVariants(selector().withBuildType("release")) {
        it.applicationId.set("org.appweaver.android")
    }
}
