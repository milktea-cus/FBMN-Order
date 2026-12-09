plugins {
    id("com.android.application")
    id("kotlin-android")
    id("dev.flutter.flutter-gradle-plugin")
}
android {
    namespace = "vn.fbmn.control"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = JavaVersion.VERSION_17.toString() }
    buildFeatures { buildConfig = true }
    val releaseOrigin = System.getenv("FBMN_CONTROL_RELEASE_ORIGIN") ?: ""
    require(releaseOrigin.isEmpty() || (Regex("https://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?").matches(releaseOrigin)
        && !releaseOrigin.contains("tando", ignoreCase = true)
        && !releaseOrigin.contains("tan-do", ignoreCase = true)))
    defaultConfig {
        applicationId = "vn.fbmn.control"
        minSdk = maxOf(flutter.minSdkVersion,23)
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        buildConfigField("String","FBMN_CONTROL_APPLICATION_ID","\"vn.fbmn.control\"")
        buildConfigField("String","FBMN_CONTROL_RELEASE_ORIGIN","\"$releaseOrigin\"")
    }
    // Production signing is intentionally unavailable in this staging package.
    // Debug is CI-only; do not publish or rename it as a release.
    buildTypes.getByName("release").signingConfig = null
}
flutter { source = "../.." }
dependencies {
    implementation("androidx.core:core:1.15.0")
    implementation("com.google.zxing:core:3.5.3")
    testImplementation("junit:junit:4.13.2")
}
