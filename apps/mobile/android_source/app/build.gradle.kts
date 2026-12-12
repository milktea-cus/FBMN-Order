plugins {
    id("com.android.application")
    id("kotlin-android")
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "vn.tando.tando"
    // Debug/local default only. The future protected release runner must supply
    // the Admin ID from its verified instance manifest; Play Customer is fixed.
    val adminApplicationId = System.getenv("FBMN_ADMIN_APPLICATION_ID")?.takeIf { it.isNotBlank() } ?: "vn.fbmn.sales"
    require(Regex("[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*){2,}").matches(adminApplicationId)
        && !adminApplicationId.startsWith("vn.tando.")
        && adminApplicationId !in setOf("vn.fbmn.order", "vn.fbmn.control")) { "Invalid FBMN Admin identity" }
    val adminReleaseOrigin = System.getenv("FBMN_ADMIN_RELEASE_ORIGIN") ?: ""
    require(adminReleaseOrigin.isEmpty() ||
        (Regex("https://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?").matches(adminReleaseOrigin)
        && !adminReleaseOrigin.contains("tando", ignoreCase = true)
        && !adminReleaseOrigin.contains("tan-do", ignoreCase = true))) { "Invalid FBMN release origin" }
    val linkHost = System.getenv("FBMN_LINK_HOST") ?: "fbmn-unconfigured.invalid"
    require(Regex("^[a-z0-9]+([.-][a-z0-9]+)*\\.[a-z]{2,}$").matches(linkHost)) { "Invalid FBMN link host" }
    buildFeatures { buildConfig = true }
    val playBuild = file("tando-play-build").isFile
    compileSdk = if (playBuild) maxOf(36, flutter.compileSdkVersion) else flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_17.toString()
    }

    defaultConfig {
        applicationId = "vn.fbmn.base"
        manifestPlaceholders["fbmnLinkHost"] = linkHost
        buildConfigField("boolean", "FBMN_PLAY_BUILD", playBuild.toString())
        buildConfigField("String", "FBMN_ADMIN_APPLICATION_ID", "\"$adminApplicationId\"")
        buildConfigField("String", "FBMN_ADMIN_RELEASE_ORIGIN", "\"$adminReleaseOrigin\"")
        // Android Keystore AES-GCM session storage requires API 23.
        minSdk = maxOf(flutter.minSdkVersion, 23)
        targetSdk = if (playBuild) maxOf(36, flutter.targetSdkVersion) else flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }
    flavorDimensions += "channel"
    productFlavors {
        create("admin") {
            dimension = "channel"
            applicationId = adminApplicationId
            resValue("string", "app_name", "FBMN Sales")
        }
        create("customer") {
            dimension = "channel"
            applicationId = "vn.fbmn.order"
            resValue("string", "app_name", "FBMN Order")
        }
    }
    // Only the OIDC release runner provides the selected channel's durable key.
    // Ordinary CI remains debug-only; never fall back to a debug key for release.
    val signingStore = System.getenv("TANDO_SIGNING_STORE")
    val signingPassword = System.getenv("TANDO_SIGNING_PASSWORD")
    if (signingStore != null || signingPassword != null) {
        require(!signingStore.isNullOrBlank() && !signingPassword.isNullOrBlank()) {
            "Incomplete Tando release signing configuration"
        }
        val durable = signingConfigs.create("tandoRelease") {
            storeFile = file(signingStore!!)
            storePassword = signingPassword
            keyAlias = "tando"
            keyPassword = signingPassword
            storeType = "PKCS12"
        }
        buildTypes.getByName("release").signingConfig = durable
    }
}

flutter {
    source = "../.."
}

dependencies {
    implementation("androidx.core:core:1.15.0")
    implementation("com.google.firebase:firebase-messaging:24.1.2")
    implementation("com.google.zxing:core:3.5.3")
    add("customerImplementation", "com.google.android.gms:play-services-code-scanner:16.1.0")
    testImplementation("junit:junit:4.13.2")
}
