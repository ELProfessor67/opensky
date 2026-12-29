plugins {
    id("com.android.application")
}

android {
    namespace = "app.opensky.phone"
    compileSdk = 37
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "app.opensky.phone"
        minSdk = 26
        targetSdk = 36
        versionCode = 3
        versionName = "0.3"
    }
    buildTypes {
        debug {
            // Nearly every phone is arm64. x86_64 is for the emulator.
            ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
        }
    }
}

// The screens are drawn with the app's own resources.
android.testOptions.unitTests.isIncludeAndroidResources = true

dependencies {
    // Sound, picture and the direct encrypted connection.
    implementation("io.github.webrtc-sdk:android:150.7871.10")
    // Finds the computer on this network or through the relay.
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    // Reads the code with the camera, on the phone itself.
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    // Draws the screens without a phone.
    testImplementation("org.robolectric:robolectric:4.18.1")
}
