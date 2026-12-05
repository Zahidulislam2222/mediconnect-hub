import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

val generatedAssets = layout.buildDirectory.dir("generated/mobileAssets")
val prepareMobileAssets by tasks.registering(Sync::class) {
    from("../../shared") { include("*.json") }
    from("../../../src/content/session-policy.json")
    from("../../../src/content/legal.json")
    from("../../../src/content/consent.json")
    from("../../../src/content/journey.json")
    from("../../../src/content/public-site.json")
    val journey = groovy.json.JsonSlurper().parse(file("../../../src/content/journey.json")) as Map<*, *>
    val media = journey["media"] as Map<*, *>
    for (key in listOf("poster", "homePoster")) {
        val asset = media[key] as String
        require(Regex("^/media/journey/[A-Za-z0-9_-]+\\.webp$").matches(asset))
        from("../../../public$asset")
    }
    val localConfig = file("../../local/mobile-config.json")
    if (localConfig.exists()) {
        from(localConfig) { rename { "mobile-config.json" } }
    } else {
        from("../../shared/mobile-config.example.json") { rename { "mobile-config.json" } }
    }
    into(generatedAssets)
}

// Release signing values live outside Git (see CREDENTIALS.md); without them the release stays unsigned.
val releaseSigning = providers.environmentVariable("MEDICONNECT_ANDROID_SIGNING").orNull?.let { path ->
    Properties().apply { file(path).inputStream().use { load(it) } }
}

android {
    namespace = "com.mediconnect.nativeapp"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.mediconnect.nativeapp"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    flavorDimensions += "residency"
    productFlavors {
        create("us") { dimension = "residency"; buildConfigField("String", "RESIDENCY", "\"US\"") }
        create("eu") {
            dimension = "residency"
            applicationIdSuffix = ".eu"
            buildConfigField("String", "RESIDENCY", "\"EU\"")
        }
    }
    signingConfigs {
        if (releaseSigning != null) create("release") {
            storeFile = file(releaseSigning.getProperty("storeFile"))
            storePassword = releaseSigning.getProperty("storePassword")
            keyAlias = releaseSigning.getProperty("keyAlias")
            keyPassword = releaseSigning.getProperty("keyPassword")
            enableV2Signing = true; enableV3Signing = true
        }
    }
    buildTypes {
        debug { applicationIdSuffix = ".debug" }
        release {
            isMinifyEnabled = true; proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release")
        }
    }
    buildFeatures { compose = true; buildConfig = true }
    sourceSets["main"].assets.srcDir(generatedAssets)
    sourceSets["test"].resources.srcDir(prepareMobileAssets)
    sourceSets["test"].resources.srcDir("../../testing")
    sourceSets["androidTest"].assets.srcDir("../../testing")
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        isCoreLibraryDesugaringEnabled = true
    }
    testOptions { unitTests.isReturnDefaultValues = false }
    // Dependency-update advisories remain visible; compatibility-pinned versions are deliberate.
    lint { abortOnError = true; checkDependencies = false }
}
kotlin { jvmToolchain(17) }
tasks.named("preBuild").configure { dependsOn(prepareMobileAssets) }

dependencies {
    constraints {
        // Align Cognito's older transitive navigation modules with the current AndroidX runtime.
        implementation(libs.navigation.fragment)
        implementation(libs.navigation.ui)
    }
    coreLibraryDesugaring(libs.desugar)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.viewmodel)
    implementation(libs.lifecycle.runtime)
    implementation(libs.amplify.auth)
    implementation(libs.coroutines.android)
    implementation(libs.okhttp)
    implementation(libs.gson)
    debugImplementation(libs.compose.ui.tooling)
    debugImplementation(libs.compose.test.manifest)
    testImplementation(libs.junit)
    testImplementation(libs.json)
    testImplementation(libs.mockwebserver)
    testImplementation(libs.okhttp.tls)
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test)
    androidTestImplementation(libs.android.test)
    androidTestImplementation(libs.test.runner)
    androidTestImplementation(libs.espresso.core)
}
