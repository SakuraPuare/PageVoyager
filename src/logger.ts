import { createWriteStream, type WriteStream } from "node:fs";

type LogLevel = "INFO" | "WARN" | "ERROR";

export class Logger {
  private readonly stream: WriteStream;

  constructor(private readonly logFilePath: string) {
    this.stream = createWriteStream(logFilePath, { flags: "a" });
  }

  info(message: string): void {
    this.write("INFO", message);
  }

  warn(message: string): void {
    this.write("WARN", message);
  }

  error(message: string): void {
    this.write("ERROR", message);
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.stream.end(() => resolve());
    });
  }

  private write(level: LogLevel, message: string): void {
    const line = `[${new Date().toISOString()}] [${level}] ${message}`;
    this.stream.write(`${line}\n`);

    if (level === "ERROR") {
      console.error(line);
      return;
    }

    if (level === "WARN") {
      console.warn(line);
      return;
    }

    console.log(line);
  }
}
