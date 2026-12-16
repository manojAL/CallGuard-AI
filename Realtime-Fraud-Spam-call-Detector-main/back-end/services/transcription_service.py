import os
import subprocess
import threading
from typing import Dict

import torch
import whisper
from whisper.tokenizer import LANGUAGES as WHISPER_LANGUAGES
from googletrans import Translator


class TranscriptionService:
    # Common Whisper hallucinations on silence/noise
    HALLUCINATION_PHRASES = {
        "thank you.",
        "thank you",
        "thanks for watching.",
        "thanks for watching",
        "subtitles by",
        "you",
        "bye.",
        "...",
    }

    def __init__(self):
        print("🔄 Initializing transcription service...")
        self._lock = threading.Lock()
        self.ffmpeg_available = self.check_ffmpeg()

        device = "cuda" if torch.cuda.is_available() else "cpu"
        preferred = os.getenv("WHISPER_MODEL", "").strip()
        if not preferred:
            preferred = "small" if device == "cuda" else "base"

        candidate_models = []
        for name in [preferred, "base", "tiny"]:
            if name and name not in candidate_models:
                candidate_models.append(name)

        self.model = None
        self.model_name = None
        last_err = None
        for model_name in candidate_models:
            try:
                print(f"🔄 Loading Whisper '{model_name}' model on {device}...")
                self.model = whisper.load_model(model_name, device=device)
                self.model_name = model_name
                print(f"✅ Whisper '{model_name}' model loaded on {device}")
                break
            except Exception as e:
                last_err = e
                print(f"⚠️ Whisper '{model_name}' failed: {e}")

        if self.model is None:
            raise RuntimeError(f"Failed to load any Whisper model: {last_err}")

        self.device = device
        self.translator = Translator()

        self.lang_names = {
            "hi": "Hindi",
            "ta": "Tamil",
            "te": "Telugu",
            "kn": "Kannada",
            "ml": "Malayalam",
            "mr": "Marathi",
            "bn": "Bengali",
            "gu": "Gujarati",
            "pa": "Punjabi",
            "en": "English",
            "ur": "Urdu",
            "es": "Spanish",
            "fr": "French",
            "de": "German",
            "ar": "Arabic",
            "zh": "Chinese",
            "ja": "Japanese",
            "ko": "Korean",
            "ta_IN": "Tamil",
            "hi_IN": "Hindi",
        }

        print("✅ Transcription service initialized")

    def check_ffmpeg(self) -> bool:
        """Check if FFmpeg is available in PATH."""
        try:
            result = subprocess.run(
                ["ffmpeg", "-version"],
                capture_output=True,
                text=True,
                timeout=5,
            )
            if result.returncode == 0:
                print("✅ FFmpeg is available")
                return True
            print(f"⚠️ FFmpeg check returned non-zero: {result.stderr}")
            return False
        except FileNotFoundError:
            print("❌ FFmpeg not found in PATH")
            return False
        except Exception as e:
            print(f"⚠️ FFmpeg check error: {e}")
            return False

    def _is_likely_hallucination(self, result: Dict, text: str) -> bool:
        cleaned = text.strip().lower()
        if not cleaned:
            return True
        segments = result.get("segments") or []
        if segments:
            avg_no_speech = sum(s.get("no_speech_prob", 0.0) for s in segments) / len(segments)
            if avg_no_speech > 0.85 and len(cleaned.split()) <= 6:
                return True
            if avg_no_speech > 0.7 and cleaned in self.HALLUCINATION_PHRASES:
                return True
        if cleaned in self.HALLUCINATION_PHRASES and len(cleaned) <= 20:
            return True
        return False

    def _translate_text(self, text: str, lang_code: str, audio_path: str) -> str:
        """Translate text to English using googletrans, with Whisper translate fallback."""
        if not text or lang_code == "en":
            return text

        # 1. Try Google Translate first (preserves nuance for Indian languages well)
        try:
            translator = Translator()
            translation = translator.translate(text, src=lang_code, dest="en")
            translated_text = (translation.text or "").strip()
            if translated_text and translated_text.lower() != text.lower():
                return translated_text
        except Exception as e:
            print(f"⚠️ Google Translate error ({lang_code}): {e}")

        # 2. Fallback to Whisper's native offline translation
        try:
            with self._lock:
                translate_result = self.model.transcribe(
                    audio_path,
                    fp16=(self.device == "cuda"),
                    verbose=False,
                    language=lang_code,
                    task="translate",
                )
            whisper_en = (translate_result.get("text") or "").strip()
            if whisper_en:
                return whisper_en
        except Exception as e:
            print(f"⚠️ Whisper translation fallback error: {e}")

        return text

    def transcribe_and_translate(self, audio_path: str) -> Dict:
        """Transcribe audio chunk and translate to English."""
        try:
            if not os.path.exists(audio_path):
                return {
                    "original_text": "",
                    "english_text": "",
                    "language": "Unknown",
                    "language_code": "en",
                    "success": False,
                    "error": f"File not found: {audio_path}",
                }

            with self._lock:
                result = self.model.transcribe(
                    audio_path,
                    fp16=(self.device == "cuda"),
                    verbose=False,
                    language=None,
                    task="transcribe",
                    condition_on_previous_text=False,
                )

            text = (result.get("text") or "").strip()
            lang_code = result.get("language") or "en"
            base_code = lang_code.split("_")[0].lower()
            lang_name = self.lang_names.get(
                lang_code,
                WHISPER_LANGUAGES.get(base_code, lang_code).title(),
            )

            if self._is_likely_hallucination(result, text):
                return {
                    "original_text": "",
                    "english_text": "",
                    "language": lang_name,
                    "language_code": lang_code,
                    "success": True,
                }

            english_text = self._translate_text(text, lang_code, audio_path)

            return {
                "original_text": text,
                "english_text": english_text,
                "language": lang_name,
                "language_code": lang_code,
                "success": True,
            }

        except Exception as e:
            print(f"❌ Transcription error: {e}")
            return {
                "original_text": "",
                "english_text": "",
                "language": "Unknown",
                "language_code": "en",
                "success": False,
                "error": str(e),
            }
