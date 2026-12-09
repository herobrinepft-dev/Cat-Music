/* Cat Music pour Android — configuration des depots et des modules. */
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // NewPipeExtractor (recherche et resolution des flux) est publie sur JitPack
        maven { url = uri("https://jitpack.io") }
    }
}

rootProject.name = "Cat Music"
include(":app")
