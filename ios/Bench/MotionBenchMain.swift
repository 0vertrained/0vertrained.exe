import Foundation

@main
struct MotionBenchMain {
    static func main() {
        exit(MotionBench.run(arguments: Array(CommandLine.arguments.dropFirst())))
    }
}
