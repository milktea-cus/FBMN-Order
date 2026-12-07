plugins {
    id("com.android.application")
    id("kotlin-android")
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "vn.tando.tando"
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
        applicationId = "vn.tando.tando"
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
            applicationId = "vn.tando.sales"
            resValue("string", "app_name", "Tân Đô Sales")
        }
        create("customer") {
            dimension = "channel"
            applicationId = "vn.tando.order"
            resValue("string", "app_name", "Tân Đô Order")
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
    testImplementation("junit:junit:4.13.2")
}
