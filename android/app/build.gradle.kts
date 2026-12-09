/* Module applicatif Cat Music.
 *
 * L'interface n'est pas reecrite : le dossier `web/` du projet de bureau est
 * ajoute tel quel aux ressources de l'APK (voir sourceSets plus bas). Le code
 * Kotlin rejoue le role de `catmusic/` cote Python : serveur local, base de
 * donnees, file d'attente, recherche, paroles, Spotify et pont JavaScript.
 */
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

/*
 * Signature de la version « release ».
 * Les valeurs viennent de variables d'environnement (secrets GitHub Actions)
 * ou, en local, d'un fichier android/keystore.properties non versionne.
 * Sans elles, l'APK release est produit non signe : l'APK debug reste installable.
 */
val keystoreProps = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}
fun secret(env: String, prop: String): String? =
    System.getenv(env)?.takeIf { it.isNotBlank() } ?: keystoreProps.getProperty(prop)

val releaseStoreFile = secret("CATMUSIC_KEYSTORE_FILE", "storeFile")
val hasReleaseSigning = releaseStoreFile != null && file(releaseStoreFile).exists()

android {
    namespace = "com.catmusic.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.catmusic.android"
        minSdk = 26          // Android 8.0 : WebView moderne et Web Audio complet
        targetSdk = 35
        // La CI fournit un numero croissant (numero d'execution du workflow)
        versionCode = (System.getenv("CATMUSIC_VERSION_CODE") ?: "1").toInt()
        versionName = System.getenv("CATMUSIC_VERSION_NAME") ?: "1.0.0"
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseStoreFile!!)
                storePassword = secret("CATMUSIC_KEYSTORE_PASSWORD", "storePassword")
                keyAlias = secret("CATMUSIC_KEY_ALIAS", "keyAlias")
                keyPassword = secret("CATMUSIC_KEY_PASSWORD", "keyPassword")
            }
        }
    }

    sourceSets["main"].assets.srcDirs(
        "src/main/assets",
        // L'interface HTML/CSS/JS partagee avec l'application de bureau.
        // Rien n'est duplique : Gradle lit directement le dossier d'origine.
        rootProject.file("../web")
    )

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (hasReleaseSigning) signingConfig = signingConfigs.getByName("release")
        }
        debug {
            isMinifyEnabled = false
            applicationIdSuffix = ".debug"   // installable a cote de la version release
            versionNameSuffix = "-debug"
        }
    }

    compileOptions {
        // NewPipeExtractor utilise java.time, java.nio et les flux Java 8+
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        buildConfig = true
    }

    packaging {
        resources.excludes += setOf(
            "META-INF/DEPENDENCIES",
            "META-INF/LICENSE*",
            "META-INF/NOTICE*",
            "META-INF/*.kotlin_module"
        )
    }

    lint {
        // L'interface web vient d'un autre dossier : on n'arrete pas la CI pour un avertissement
        abortOnError = false
        checkReleaseBuilds = false
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.documentfile:documentfile:1.0.1")
    implementation("androidx.webkit:webkit:1.12.1")

    // Notification de lecture et commandes de l'ecran verrouille
    implementation("androidx.media:media:1.7.0")

    // Serveur HTTP local : sert l'interface et relaie les flux (requetes Range)
    implementation("org.nanohttpd:nanohttpd:2.3.1")

    // Client HTTP (flux, pochettes, LRCLIB, Spotify, telechargements)
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    // Recherche et resolution des flux — equivalent Android de yt-dlp.
    // A tenir a jour : YouTube change regulierement, les anciennes versions cessent de fonctionner.
    implementation("com.github.TeamNewPipe:NewPipeExtractor:v0.27.1")

    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs_nio:2.1.5")
}
