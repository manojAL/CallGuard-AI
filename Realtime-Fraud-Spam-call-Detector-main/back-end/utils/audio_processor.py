import os
import subprocess
import tempfile
from typing import Dict, List, Optional, Tuple
import librosa
import numpy as np
import soundfile as sf


class AudioProcessor:
    TARGET_SR = 16000
    SILENCE_RMS_THRESHOLD = 0.004
    SILENCE_PEAK_THRESHOLD = 0.01

    @staticmethod
    def _load_audio_robust(audio_path: str, sr: int = TARGET_SR) -> Tuple[np.ndarray, int]:
        """Load audio using librosa with FFmpeg WAV transcoding fallback for exotic formats."""
        try:
            audio, loaded_sr = librosa.load(audio_path, sr=sr, mono=True)
            return audio, loaded_sr
        except Exception as primary_err:
            temp_wav = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
            temp_wav.close()
            try:
                cmd = [
                    "ffmpeg",
                    "-y",
                    "-i",
                    audio_path,
                    "-ar",
                    str(sr),
                    "-ac",
                    "1",
                    "-f",
                    "wav",
                    temp_wav.name,
                ]
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
                if proc.returncode != 0:
                    raise RuntimeError(f"FFmpeg decode failed: {proc.stderr or primary_err}")
                audio, loaded_sr = sf.read(temp_wav.name, dtype="float32")
                if audio.ndim > 1:
                    audio = np.mean(audio, axis=1)
                return audio, loaded_sr
            finally:
                if os.path.exists(temp_wav.name):
                    try:
                        os.remove(temp_wav.name)
                    except OSError:
                        pass

    @classmethod
    def segment_audio_with_metadata(
        cls, audio_path: str, segment_duration: float = 5.0
    ) -> Tuple[List[Dict], Optional[int], float]:
        """
        Segment audio into fixed-duration chunks while preserving exact timeline metadata.
        Returns: (segment_dicts, sample_rate, total_duration_seconds)
        """
        try:
            audio, sr = cls._load_audio_robust(audio_path, sr=cls.TARGET_SR)
            if audio is None or len(audio) == 0:
                return [], sr, 0.0

            total_duration = float(len(audio) / sr)
            segment_samples = max(int(segment_duration * sr), sr)
            num_segments = int(np.ceil(len(audio) / segment_samples))

            segments: List[Dict] = []
            for i in range(num_segments):
                start_sample = i * segment_samples
                end_sample = min((i + 1) * segment_samples, len(audio))
                chunk = audio[start_sample:end_sample]

                # Merge very short trailing chunk (< 0.5s) into previous segment if non-empty
                if len(chunk) < int(0.5 * sr) and segments:
                    prev = segments[-1]
                    prev["audio"] = np.concatenate([prev["audio"], chunk])
                    prev["end_time"] = float(end_sample / sr)
                    prev["timestamp"] = f"{prev['start_time']:.1f}-{prev['end_time']:.1f}s"
                    prev["rms"] = float(np.sqrt(np.mean(np.square(prev["audio"]))))
                    prev["is_silence"] = bool(
                        prev["rms"] < cls.SILENCE_RMS_THRESHOLD
                        and np.max(np.abs(prev["audio"])) < cls.SILENCE_PEAK_THRESHOLD
                    )
                    continue

                start_time = float(start_sample / sr)
                end_time = float(end_sample / sr)
                rms = float(np.sqrt(np.mean(np.square(chunk)))) if len(chunk) > 0 else 0.0
                peak = float(np.max(np.abs(chunk))) if len(chunk) > 0 else 0.0
                is_silence = rms < cls.SILENCE_RMS_THRESHOLD and peak < cls.SILENCE_PEAK_THRESHOLD

                segments.append(
                    {
                        "segment_id": len(segments) + 1,
                        "audio": chunk,
                        "start_time": round(start_time, 2),
                        "end_time": round(end_time, 2),
                        "timestamp": f"{start_time:.1f}-{end_time:.1f}s",
                        "rms": rms,
                        "is_silence": bool(is_silence),
                    }
                )

            return segments, sr, round(total_duration, 2)
        except Exception as e:
            print(f"❌ Error segmenting audio: {e}")
            return [], None, 0.0

    @classmethod
    def segment_audio(
        cls, audio_path: str, segment_duration: int = 5
    ) -> Tuple[List[np.ndarray], List[str], Optional[int]]:
        """Backward-compatible wrapper returning non-silent chunks and timestamps."""
        meta, sr, _ = cls.segment_audio_with_metadata(audio_path, segment_duration=segment_duration)
        if not meta or sr is None:
            return [], [], None
        non_silent = [m for m in meta if not m["is_silence"]]
        return [m["audio"] for m in non_silent], [m["timestamp"] for m in non_silent], sr

    @staticmethod
    def save_temp_segment(audio_data: np.ndarray, sr: int) -> str:
        """Save audio segment to temporary WAV file."""
        temp_file = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        temp_file.close()
        sf.write(temp_file.name, audio_data, sr)
        return temp_file.name

    @classmethod
    def decode_live_chunk_to_wav(
        cls, audio_bytes: bytes, mime_type: str = "audio/webm"
    ) -> Tuple[Optional[str], bool, float]:
        """
        Convert raw browser MediaRecorder audio bytes into a 16kHz mono WAV temp file.
        Returns: (wav_path_or_None, is_silence, duration_seconds)
        """
        ext = ".webm"
        lower = (mime_type or "").lower()
        if "ogg" in lower:
            ext = ".ogg"
        elif "mp4" in lower or "m4a" in lower:
            ext = ".mp4"
        elif "wav" in lower:
            ext = ".wav"

        raw_file = tempfile.NamedTemporaryFile(suffix=ext, delete=False)
        wav_file = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        raw_file.write(audio_bytes)
        raw_file.close()
        wav_file.close()

        try:
            cmd = [
                "ffmpeg",
                "-y",
                "-i",
                raw_file.name,
                "-ar",
                str(cls.TARGET_SR),
                "-ac",
                "1",
                "-f",
                "wav",
                wav_file.name,
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
            if proc.returncode != 0 or not os.path.exists(wav_file.name):
                if os.path.exists(wav_file.name):
                    os.remove(wav_file.name)
                return None, True, 0.0

            audio, sr = sf.read(wav_file.name, dtype="float32")
            if audio.ndim > 1:
                audio = np.mean(audio, axis=1)
            if len(audio) == 0:
                os.remove(wav_file.name)
                return None, True, 0.0

            rms = float(np.sqrt(np.mean(np.square(audio))))
            peak = float(np.max(np.abs(audio)))
            duration = float(len(audio) / sr)
            is_silence = rms < cls.SILENCE_RMS_THRESHOLD and peak < cls.SILENCE_PEAK_THRESHOLD
            return wav_file.name, bool(is_silence), round(duration, 2)
        except Exception as e:
            print(f"❌ Live chunk decode error: {e}")
            if os.path.exists(wav_file.name):
                try:
                    os.remove(wav_file.name)
                except OSError:
                    pass
            return None, True, 0.0
        finally:
            if os.path.exists(raw_file.name):
                try:
                    os.remove(raw_file.name)
                except OSError:
                    pass
