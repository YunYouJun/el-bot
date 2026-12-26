// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ElBotConsole",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "ElBotConsoleCore", targets: ["ElBotConsoleCore"]),
        .executable(name: "ElBotConsole", targets: ["ElBotConsole"]),
    ],
    targets: [
        .target(
            name: "ElBotConsoleCore",
            path: "Sources/ElBotConsoleCore"
        ),
        .executableTarget(
            name: "ElBotConsole",
            dependencies: ["ElBotConsoleCore"],
            path: "Sources/ElBotConsole"
        ),
        .testTarget(
            name: "ElBotConsoleTests",
            dependencies: ["ElBotConsoleCore"],
            path: "Tests/ElBotConsoleTests"
        ),
    ]
)
