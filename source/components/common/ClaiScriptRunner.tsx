import os from "os";
import React, { useState, useEffect } from "react";
import { Text, Box } from "ink";
import dotenv from "dotenv";
import fs from "fs/promises";
import path from "path";
import { exec } from "child_process";
import util from "util";
import {
  ConfirmInput,
  Alert,
  StatusMessage,
  UnorderedList,
} from "@inkjs/ui";

dotenv.config();
const execPromise = util.promisify(exec);

type GeminiProps = {
  query: string;
  onComplete: (output: string) => void;
};

const MAX_RETRIES = 3;
const RETRY_DELAY = 2000;

const DANGEROUS_PATTERNS = [
  /\brm\b/,
  /\brmdir\b/,
  /\bdd\b/,
  /\bmv\b/,
  /\bchmod\b/,
  /\bchown\b/,
  /\bsed\b.*-i/,
  /\b>>\b/,
  /\b>\b/,
];

const renderProgressBar = (percent: number) => {
  const width = 20; // length of bar
  const filled = Math.round((percent / 100) * width);
  return (
    "[" +
    "█".repeat(filled) +
    "-".repeat(width - filled) +
    `] ${percent}%`
  );
};

const ClaiScriptRunner = ({ query, onComplete }: GeminiProps) => {
  const [output, setOutput] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [retryCount, setRetryCount] = useState(0);
  const [scriptContent, setScriptContent] = useState("");
  const [isDangerous, setIsDangerous] = useState(false);
  const [waitingForConfirmation, setWaitingForConfirmation] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [progress, setProgress] = useState(0);

  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const checkForDangerousOperations = (script: string) => {
    return DANGEROUS_PATTERNS.some((pattern) => pattern.test(script));
  };

  const handleGemini = async () => {
    try {
      const apiKey = process.env["GEMINI_API_KEY"];
      if (!apiKey) throw new Error("Missing GEMINI_API_KEY in .env");

      const prompt = `You are a script generator.
- If the OS is Linux or macOS, generate a valid bash script starting with #!/bin/bash.
- If the OS is Windows, generate a valid PowerShell script starting with #!/usr/bin/env pwsh.
Do not include explanations, comments, or markdown formatting.
Use the current directory (.) as the base directory.

Task: ${query}`;

      const response = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash-latest:generateContent?key=" +
          apiKey,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
          }),
        }
      );

      const data = await response.json();
      console.log("Gemini API raw response:", data);

      const generatedText =
        data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();

      if (generatedText) {
        setScriptContent(generatedText);
        setIsDangerous(checkForDangerousOperations(generatedText));
        setWaitingForConfirmation(true);
        setIsLoading(false);
      } else {
        throw new Error("No valid response received from Gemini.");
      }
    } catch (error) {
      console.error("Error:", error);
      if (retryCount < MAX_RETRIES) {
        setRetryCount((prevCount) => prevCount + 1);
        setOutput(
          `Attempt ${retryCount + 1} failed. Retrying in ${
            RETRY_DELAY / 1000
          } seconds...`
        );
        await delay(RETRY_DELAY);
        handleGemini();
      } else {
        const errorMessage = `Error: ${
          error instanceof Error ? error.message : String(error)
        }\nMax retries reached. Please try again later.`;
        setOutput(errorMessage);
        setIsLoading(false);
        onComplete(errorMessage);
      }
    }
  };

  const executeScript = async () => {
    try {
      setIsExecuting(true);
      setProgress(0);

      const interval = setInterval(() => {
        setProgress((prev) => {
          if (prev >= 95) return prev;
          return prev + 5;
        });
      }, 500);

      const executionDir = process.env["PWD"] || process.cwd();
      const isWindows = os.platform() === "win32";

      // Decide extension
      let extension = ".sh";
      if (isWindows && scriptContent.trim().startsWith("#!/usr/bin/env pwsh")) {
        extension = ".ps1";
      }

      const filename = `script_${Date.now()}${extension}`;
      const historyDir = path.join(executionDir, "clai_history");
      const outputPath = path.join(historyDir, filename);

      await fs.mkdir(historyDir, { recursive: true });
      await fs.writeFile(outputPath, scriptContent, "utf8");
      await fs.chmod(outputPath, 0o755);

      let command: string;
      if (extension === ".ps1") {
        command = `powershell -ExecutionPolicy Bypass -File "${outputPath}"`;
      } else {
        if (isWindows) {
          const possiblePaths = [
            "C:\\Program Files\\Git\\bin\\bash.exe",
            "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
            "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
          ];

          let gitBashPath: string | undefined;
          for (const p of possiblePaths) {
            try {
              await fs.access(p);
              gitBashPath = p;
              break;
            } catch {}
          }

          if (!gitBashPath) {
            throw new Error("Git Bash not found. Please install Git for Windows.");
          }

          command = `"${gitBashPath}" "${outputPath}"`;
        } else {
          command = `bash "${outputPath}"`;
        }
      }

      const { stdout, stderr } = await execPromise(command, {
        cwd: executionDir,
        maxBuffer: 10 * 1024 * 1024,
        timeout: 15000,
      });

      clearInterval(interval);
      setProgress(100);
      setIsExecuting(false);

      const successMessage =
        ` Script saved to: ${outputPath}\n\n` +
        ` Output:\n${stdout || "(no stdout)"}\n\n` +
        (stderr ? ` Errors:\n${stderr}` : "");

      setOutput(successMessage);
      onComplete(successMessage);
    } catch (err: any) {
      setIsExecuting(false);
      setProgress(100);

      const errorMessage =
        `Failed to execute script:\n` +
        (err.stdout ? `Stdout:\n${err.stdout}\n` : "") +
        (err.stderr ? `Stderr:\n${err.stderr}\n` : "") +
        `Message:\n${err.message}`;
      setOutput(errorMessage);
      onComplete(errorMessage);
    }
  };

  useEffect(() => {
    if (query) {
      handleGemini();
    }
  }, [query]);

  if (isLoading) {
    return <Text>Generating bash script with Gemini... ⏳</Text>;
  }

  if (waitingForConfirmation) {
    return (
      <Box flexDirection="column" borderStyle="round" borderColor="cyan" padding={1}>
        <StatusMessage variant="info">Generated Script:</StatusMessage>
        <Box marginY={1} paddingX={1} borderStyle="single" borderColor="gray">
          <Text>{scriptContent}</Text>
        </Box>
        {isDangerous ? (
          <Alert variant="warning">
            This script contains potentially dangerous operations. Review carefully!
          </Alert>
        ) : null}
        {isExecuting ? (
          <Box flexDirection="column" marginY={1}>
            <Text>Executing script... ⏳</Text>
            <Text>{renderProgressBar(progress)}</Text>
          </Box>
        ) : (
          <>
            <Text>Do you want to execute this script?</Text>
            <ConfirmInput
              onConfirm={executeScript}
              onCancel={() => {
                setOutput("Script execution cancelled by user.");
                onComplete("Script execution cancelled by user.");
                setWaitingForConfirmation(false);
              }}
            />
          </>
        )}
      </Box>
    );
  }

  return (
    <Box flexDirection="column" padding={1}>
      <StatusMessage variant="success">Execution Result:</StatusMessage>
      <UnorderedList>
        {output.split("\n").map((line, index) => (
          <UnorderedList.Item key={index}>
            <Text>{line}</Text>
          </UnorderedList.Item>
        ))}
      </UnorderedList>
    </Box>
  );
};

export default ClaiScriptRunner;
