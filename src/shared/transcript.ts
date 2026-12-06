import { isCount, isObject } from "./decode.ts";

export const transcriptPath = /^transcripts\/[A-Za-z0-9_-]+\.srt$/;

export interface TranscriptRange {
  readonly start: number;
  readonly end: number;
}

export interface TranscriptReference extends TranscriptRange {
  readonly file: string;
}

export interface TranscriptCue extends TranscriptRange {
  readonly text: string;
}

export function isTranscriptRange(value: unknown): value is TranscriptRange {
  return (
    isObject(value) &&
    Object.keys(value).length === 2 &&
    isCount(value.start) &&
    isCount(value.end) &&
    value.end > value.start
  );
}

function subtitleSeconds(timestamp: string): number {
  return (
    Number(timestamp.slice(0, 2)) * 3600 +
    Number(timestamp.slice(3, 5)) * 60 +
    Number(timestamp.slice(6, 8)) +
    Number(timestamp.slice(9, 12)) / 1000
  );
}

export function parseTranscript(content: string): TranscriptCue[] {
  return content
    .replaceAll("\r\n", "\n")
    .trim()
    .split(/\n(?:[ \t]*\n)+/)
    .flatMap(block => {
      const cue = /^\d+\n(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3})\n([\s\S]+)$/.exec(block);
      if (!cue?.[1] || !cue[2] || !cue[3]?.trim()) return [];
      return [
        {
          start: subtitleSeconds(cue[1]),
          end: subtitleSeconds(cue[2]),
          text: cue[3].trim().replace(/\s+/g, " ")
        }
      ];
    });
}

export function formatTranscriptTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = Math.floor(seconds % 60);
  return [hours, minutes, remainder].map(part => String(part).padStart(2, "0")).join(":");
}
