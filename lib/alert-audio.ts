export const MAX_MP3_BYTES = 30 * 1024 * 1024;

interface AudioFileDescriptor {
  name: string;
  type: string;
  size: number;
}

export function validateMp3File(file: AudioFileDescriptor): string | null {
  const looksLikeMp3 = file.type === "audio/mpeg" || file.name.toLowerCase().endsWith(".mp3");
  if (!looksLikeMp3) return "Choose an MP3 audio file.";
  if (file.size > MAX_MP3_BYTES) return "Choose an MP3 smaller than 30 MB.";
  if (file.size === 0) return "The selected MP3 is empty.";
  return null;
}
