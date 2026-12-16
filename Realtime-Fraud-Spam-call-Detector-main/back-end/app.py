import base64
import os
import sys
import threading
import time
import uuid
from datetime import datetime
from typing import Dict, List, Optional

from dotenv import load_dotenv
from flask import Flask, jsonify, request, send_file
from flask_cors import CORS
from flask_socketio import SocketIO, emit, join_room
from werkzeug.utils import secure_filename

# Load environment variables
load_dotenv()

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.append(BASE_DIR)

# Initialize Flask app
app = Flask(__name__)
app.config["SECRET_KEY"] = os.getenv("SECRET_KEY", "dev_secret_key")
app.config["UPLOAD_FOLDER"] = os.path.join(BASE_DIR, "uploads")
app.config["MAX_CONTENT_LENGTH"] = 100 * 1024 * 1024  # 100MB limit

os.makedirs(app.config["UPLOAD_FOLDER"], exist_ok=True)

# Initialize CORS
CORS(app, resources={r"/*": {"origins": "*"}})

# Use threading async_mode for rock-solid compatibility with PyTorch, Whisper, and FFmpeg
socketio = SocketIO(
    app,
    cors_allowed_origins="*",
    async_mode="threading",
    ping_timeout=60,
    ping_interval=25,
    max_http_buffer_size=10 * 1024 * 1024,
)
print("✅ SocketIO initialized with threading async mode")

from services.fraud_detection_service import FraudDetectionService
from services.transcription_service import TranscriptionService
from utils.audio_processor import AudioProcessor

# Initialize services safely without hard-crashing the server
audio_processor = AudioProcessor()
transcription_service: Optional[TranscriptionService] = None
fraud_detection_service: Optional[FraudDetectionService] = None
startup_errors: List[str] = []

try:
    transcription_service = TranscriptionService()
except Exception as e:
    err_msg = f"TranscriptionService init failed: {e}"
    print(f"❌ {err_msg}")
    startup_errors.append(err_msg)

try:
    model_path = os.getenv("MODEL_PATH", os.path.join(BASE_DIR, "model", "fraud_call_detector_best_model.pkl"))
    if not os.path.isabs(model_path):
        model_path = os.path.join(BASE_DIR, model_path)
    fraud_detection_service = FraudDetectionService(model_path=model_path)
except Exception as e:
    err_msg = f"FraudDetectionService init failed: {e}"
    print(f"❌ {err_msg}")
    startup_errors.append(err_msg)

# Thread-safe session store
sessions_lock = threading.Lock()
active_sessions: Dict[str, Dict] = {}

DEFAULT_SEGMENT_DURATION = float(os.getenv("SEGMENT_DURATION", "5"))


def _get_session_snapshot(session_id: str) -> Optional[Dict]:
    with sessions_lock:
        session = active_sessions.get(session_id)
        if not session:
            return None
        return {
            "session_id": session_id,
            "mode": session.get("mode", "upload"),
            "status": session.get("status", "uploaded"),
            "segments_analyzed": len(session.get("segments", [])),
            "speech_segments": sum(1 for s in session.get("segments", []) if not s.get("is_silence")),
            "total_segments": session.get("total_segments", 0),
            "segment_duration": session.get("segment_duration", DEFAULT_SEGMENT_DURATION),
            "audio_duration": session.get("audio_duration", 0.0),
            "is_processing": session.get("is_processing", False),
            "detected_language": session.get("detected_language"),
            "segments": list(session.get("segments", [])),
            "created_at": session.get("created_at"),
            "completed_at": session.get("completed_at"),
            "error": session.get("error"),
        }


def _emit_to_session(event: str, payload: Dict, session_id: str):
    socketio.emit(event, payload, to=session_id)


def _compute_stats(segments: List[Dict]) -> Dict:
    speech_segments = [s for s in segments if not s.get("is_silence")]
    fraud_count = sum(1 for s in speech_segments if s.get("classification") == "fraud")
    spam_count = sum(1 for s in speech_segments if s.get("classification") == "spam")
    normal_count = sum(1 for s in speech_segments if s.get("classification") == "normal")
    avg_risk = (
        round(sum(s.get("risk_score", 0) for s in speech_segments) / len(speech_segments), 1)
        if speech_segments
        else 0.0
    )
    max_risk = max((s.get("risk_score", 0) for s in speech_segments), default=0)
    return {
        "total_segments": len(segments),
        "speech_segments": len(speech_segments),
        "fraud_segments": fraud_count,
        "spam_segments": spam_count,
        "normal_segments": normal_count,
        "average_risk_score": avg_risk,
        "max_risk_score": max_risk,
    }


def _analyze_wav_and_build_segment(
    session_id: str,
    wav_path: str,
    segment_id: int,
    start_time: float,
    end_time: float,
    timestamp: str,
    is_silence: bool = False,
) -> Dict:
    if is_silence or transcription_service is None:
        return {
            "segment_id": segment_id,
            "start_time": round(start_time, 2),
            "end_time": round(end_time, 2),
            "timestamp": timestamp,
            "original_text": "",
            "english_text": "",
            "language": "Silence" if is_silence else "Unknown",
            "language_code": "en",
            "classification": "normal",
            "fraud_probability": 0.0,
            "spam_probability": 0.0,
            "normal_probability": 1.0,
            "risk_score": 0,
            "indicators": [],
            "reason": "No speech detected in this interval" if is_silence else "Transcription service unavailable",
            "is_silence": True,
        }

    transcription_result = transcription_service.transcribe_and_translate(wav_path)
    original_text = (transcription_result.get("original_text") or "").strip()
    english_text = (transcription_result.get("english_text") or "").strip()
    language = transcription_result.get("language") or "Unknown"
    language_code = transcription_result.get("language_code") or "en"

    if not original_text:
        return {
            "segment_id": segment_id,
            "start_time": round(start_time, 2),
            "end_time": round(end_time, 2),
            "timestamp": timestamp,
            "original_text": "",
            "english_text": "",
            "language": language,
            "language_code": language_code,
            "classification": "normal",
            "fraud_probability": 0.0,
            "spam_probability": 0.0,
            "normal_probability": 1.0,
            "risk_score": 0,
            "indicators": [],
            "reason": "No speech detected in this interval",
            "is_silence": True,
        }

    # Build rolling context from last 2 non-silent segments
    with sessions_lock:
        session = active_sessions.get(session_id)
        recent_texts = []
        if session:
            for prev_seg in session.get("segments", [])[-4:]:
                if not prev_seg.get("is_silence") and prev_seg.get("english_text"):
                    recent_texts.append(prev_seg["english_text"])
        context_text = " ".join(recent_texts[-2:])

    if fraud_detection_service:
        fraud_result = fraud_detection_service.predict(english_text or original_text, context_text=context_text)
    else:
        fraud_result = {
            "classification": "normal",
            "fraud_probability": 0.0,
            "spam_probability": 0.0,
            "normal_probability": 1.0,
            "risk_score": 0,
            "indicators": [],
            "reason": "Fraud detection service unavailable",
        }

    return {
        "segment_id": segment_id,
        "start_time": round(start_time, 2),
        "end_time": round(end_time, 2),
        "timestamp": timestamp,
        "original_text": original_text,
        "english_text": english_text or original_text,
        "language": language,
        "language_code": language_code,
        "classification": fraud_result["classification"],
        "fraud_probability": fraud_result["fraud_probability"],
        "spam_probability": fraud_result["spam_probability"],
        "normal_probability": fraud_result["normal_probability"],
        "risk_score": fraud_result.get("risk_score", 0),
        "indicators": fraud_result.get("indicators", []),
        "reason": fraud_result.get("reason", ""),
        "is_silence": False,
    }


def _record_and_emit_segment(session_id: str, segment_data: Dict):
    with sessions_lock:
        session = active_sessions.get(session_id)
        if not session:
            return
        # Deduplicate by segment_id
        existing_ids = {s["segment_id"] for s in session["segments"]}
        if segment_data["segment_id"] not in existing_ids:
            session["segments"].append(segment_data)
            session["segments"].sort(key=lambda s: s["segment_id"])
        session["segments_analyzed"] = len(session["segments"])
        if not segment_data.get("is_silence") and segment_data.get("language"):
            session["detected_language"] = segment_data["language"]
        total_segments = session.get("total_segments", len(session["segments"]))
        analyzed_count = len(session["segments"])

    _emit_to_session(
        "segment_update",
        {
            "session_id": session_id,
            "segment": segment_data,
            "total_segments": analyzed_count,
            "expected_total_segments": total_segments,
            "segment_number": segment_data["segment_id"],
        },
        session_id,
    )


@app.errorhandler(413)
def file_too_large(_e):
    return jsonify({"success": False, "error": "File too large (max 100MB)"}), 413


@app.errorhandler(404)
def not_found(_e):
    return jsonify({"success": False, "error": "Endpoint not found"}), 404


@app.errorhandler(500)
def internal_error(e):
    return jsonify({"success": False, "error": f"Internal server error: {e}"}), 500


@app.route("/")
def index():
    return jsonify(
        {
            "status": "running",
            "message": "Real-Time Audio Fraud & Spam Detection API",
            "version": "2.0.0",
            "model_available": fraud_detection_service is not None and fraud_detection_service.model is not None,
            "transcription_available": transcription_service is not None,
            "whisper_model": transcription_service.model_name if transcription_service else None,
            "ffmpeg_available": transcription_service.ffmpeg_available if transcription_service else audio_processor is not None,
        }
    )


@app.route("/api/health", methods=["GET"])
def health_check():
    with sessions_lock:
        session_count = len(active_sessions)
    return jsonify(
        {
            "status": "healthy" if transcription_service is not None else "degraded",
            "timestamp": datetime.now().isoformat(),
            "sessions_active": session_count,
            "model_loaded": fraud_detection_service is not None and fraud_detection_service.model is not None,
            "transcription_loaded": transcription_service is not None,
            "whisper_model": transcription_service.model_name if transcription_service else None,
            "ffmpeg_available": transcription_service.ffmpeg_available if transcription_service else False,
            "default_segment_duration": DEFAULT_SEGMENT_DURATION,
            "startup_errors": startup_errors,
        }
    )


@app.route("/api/upload", methods=["POST"])
def upload_audio():
    """Handle audio file upload."""
    try:
        if "audio" not in request.files:
            return jsonify({"error": "No audio file provided", "success": False}), 400

        audio_file = request.files["audio"]
        if not audio_file or not audio_file.filename:
            return jsonify({"error": "No file selected", "success": False}), 400

        safe_name = secure_filename(audio_file.filename) or "audio_upload.wav"
        session_id = f"{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:8]}"
        filename = f"{session_id}_{safe_name}"
        filepath = os.path.join(app.config["UPLOAD_FOLDER"], filename)
        audio_file.save(filepath)

        file_size = os.path.getsize(filepath)
        if file_size == 0:
            os.remove(filepath)
            return jsonify({"error": "Uploaded file is empty", "success": False}), 400

        print(f"📁 Audio uploaded: {filename} ({file_size} bytes)")

        with sessions_lock:
            active_sessions[session_id] = {
                "mode": "upload",
                "filepath": filepath,
                "filename": safe_name,
                "status": "uploaded",
                "segments_analyzed": 0,
                "total_segments": 0,
                "segment_duration": DEFAULT_SEGMENT_DURATION,
                "audio_duration": 0.0,
                "segments": [],
                "is_processing": False,
                "stop_requested": False,
                "created_at": datetime.now().isoformat(),
                "client_connected": False,
                "detected_language": None,
                "error": None,
            }

        return jsonify(
            {
                "success": True,
                "session_id": session_id,
                "message": "Audio uploaded successfully",
                "filename": filename,
                "upload_time": datetime.now().isoformat(),
            }
        )

    except Exception as e:
        print(f"❌ Upload error: {e}")
        return jsonify({"error": str(e), "success": False}), 500


@app.route("/api/live/start", methods=["POST"])
def start_live_session():
    """Create a live microphone streaming analysis session."""
    if transcription_service is None:
        return jsonify({"success": False, "error": "Transcription service is not ready"}), 503

    session_id = f"live_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:8]}"
    with sessions_lock:
        active_sessions[session_id] = {
            "mode": "live",
            "filepath": None,
            "filename": "Live Microphone Stream",
            "status": "processing",
            "segments_analyzed": 0,
            "total_segments": 0,
            "segment_duration": 4.0,
            "audio_duration": 0.0,
            "segments": [],
            "is_processing": True,
            "stop_requested": False,
            "created_at": datetime.now().isoformat(),
            "client_connected": False,
            "detected_language": None,
            "error": None,
        }

    return jsonify(
        {
            "success": True,
            "session_id": session_id,
            "mode": "live",
            "status": "processing",
            "started_at": datetime.now().isoformat(),
        }
    )


@app.route("/api/analyze/<session_id>", methods=["POST"])
def start_analysis(session_id):
    """Start analysis for an uploaded audio session."""
    with sessions_lock:
        session = active_sessions.get(session_id)
        if not session:
            return jsonify({"error": "Session not found", "success": False}), 404

        if session.get("is_processing"):
            return jsonify(
                {
                    "success": True,
                    "session_id": session_id,
                    "message": "Analysis already in progress",
                    "status": session["status"],
                }
            )

        if session.get("status") == "completed" and session.get("segments"):
            return jsonify(
                {
                    "success": True,
                    "session_id": session_id,
                    "message": "Analysis already completed",
                    "status": "completed",
                }
            )

        body = request.get_json(silent=True) or {}
        req_seg_dur = body.get("segment_duration", DEFAULT_SEGMENT_DURATION)
        try:
            segment_duration = max(3.0, min(30.0, float(req_seg_dur)))
        except (TypeError, ValueError):
            segment_duration = DEFAULT_SEGMENT_DURATION

        session["is_processing"] = True
        session["stop_requested"] = False
        session["status"] = "processing"
        session["segment_duration"] = segment_duration
        session["error"] = None
        filepath = session["filepath"]

    print(f"🔍 Starting real-time analysis for session: {session_id} (chunk={segment_duration}s)")

    def analysis_wrapper():
        try:
            analyze_audio(session_id, filepath, segment_duration=segment_duration)
        except Exception as e:
            print(f"❌ Analysis wrapper error for {session_id}: {e}")
            with sessions_lock:
                if session_id in active_sessions:
                    active_sessions[session_id]["is_processing"] = False
                    active_sessions[session_id]["status"] = "error"
                    active_sessions[session_id]["error"] = str(e)
            _emit_to_session("analysis_error", {"session_id": session_id, "message": str(e)}, session_id)

    socketio.start_background_task(analysis_wrapper)

    return jsonify(
        {
            "success": True,
            "session_id": session_id,
            "message": "Analysis started",
            "status": "processing",
            "segment_duration": segment_duration,
            "started_at": datetime.now().isoformat(),
        }
    )


def analyze_audio(session_id: str, audio_path: str, segment_duration: float = DEFAULT_SEGMENT_DURATION):
    """Main audio analysis worker running in a background thread."""
    try:
        if transcription_service is None:
            raise RuntimeError("Transcription service failed to initialize on startup.")

        segments_meta, sr, total_duration = audio_processor.segment_audio_with_metadata(
            audio_path, segment_duration=segment_duration
        )

        if not segments_meta or sr is None:
            error_msg = "Unable to decode audio segments. The file may be silent, empty, or corrupted."
            print(f"❌ {error_msg}")
            with sessions_lock:
                if session_id in active_sessions:
                    active_sessions[session_id]["is_processing"] = False
                    active_sessions[session_id]["status"] = "error"
                    active_sessions[session_id]["error"] = error_msg
            _emit_to_session("analysis_error", {"session_id": session_id, "message": error_msg}, session_id)
            return

        total_segments = len(segments_meta)
        with sessions_lock:
            session = active_sessions.get(session_id)
            if not session:
                return
            session["total_segments"] = total_segments
            session["audio_duration"] = total_duration
            session["segment_duration"] = segment_duration

        print(f"📊 Session {session_id}: {total_segments} segments ({total_duration:.1f}s total)")

        _emit_to_session(
            "analysis_started",
            {
                "session_id": session_id,
                "total_segments": total_segments,
                "audio_duration": total_duration,
                "segment_duration": segment_duration,
                "message": f"Starting real-time analysis of {total_segments} segments",
            },
            session_id,
        )

        stopped_early = False
        for idx, meta in enumerate(segments_meta):
            with sessions_lock:
                session = active_sessions.get(session_id)
                if not session or session.get("stop_requested", False):
                    stopped_early = True
                    break

            seg_id = meta["segment_id"]
            _emit_to_session(
                "analysis_progress",
                {
                    "session_id": session_id,
                    "current_segment": seg_id,
                    "total_segments": total_segments,
                    "stage": "analyzing",
                },
                session_id,
            )

            temp_file = None
            try:
                if not meta["is_silence"]:
                    temp_file = audio_processor.save_temp_segment(meta["audio"], sr)

                segment_data = _analyze_wav_and_build_segment(
                    session_id=session_id,
                    wav_path=temp_file or "",
                    segment_id=seg_id,
                    start_time=meta["start_time"],
                    end_time=meta["end_time"],
                    timestamp=meta["timestamp"],
                    is_silence=meta["is_silence"],
                )
                _record_and_emit_segment(session_id, segment_data)

            except Exception as e:
                print(f"❌ Error processing segment {seg_id}: {e}")
                fallback_segment = {
                    "segment_id": seg_id,
                    "start_time": meta["start_time"],
                    "end_time": meta["end_time"],
                    "timestamp": meta["timestamp"],
                    "original_text": "",
                    "english_text": "",
                    "language": "Unknown",
                    "language_code": "en",
                    "classification": "normal",
                    "fraud_probability": 0.0,
                    "spam_probability": 0.0,
                    "normal_probability": 1.0,
                    "risk_score": 0,
                    "indicators": [],
                    "reason": f"Segment error recovered: {e}",
                    "is_silence": True,
                }
                _record_and_emit_segment(session_id, fallback_segment)
                _emit_to_session(
                    "segment_error",
                    {"session_id": session_id, "segment_number": seg_id, "error": str(e)},
                    session_id,
                )
            finally:
                if temp_file and os.path.exists(temp_file):
                    try:
                        os.remove(temp_file)
                    except OSError:
                        pass

        with sessions_lock:
            session = active_sessions.get(session_id)
            if not session:
                return
            session["is_processing"] = False
            if stopped_early or session.get("stop_requested", False):
                session["status"] = "stopped"
                session["stopped_at"] = datetime.now().isoformat()
                segments_copy = list(session["segments"])
            else:
                session["status"] = "completed"
                session["completed_at"] = datetime.now().isoformat()
                segments_copy = list(session["segments"])
                completed_at = session["completed_at"]

        if stopped_early:
            print(f"⏹️ Analysis stopped early for session: {session_id}")
            _emit_to_session(
                "analysis_stopped",
                {
                    "session_id": session_id,
                    "message": "Analysis stopped by user",
                    "segments_analyzed": len(segments_copy),
                    "total_segments": total_segments,
                },
                session_id,
            )
            return

        _emit_to_session(
            "analysis_complete",
            {
                "session_id": session_id,
                "total_segments": len(segments_copy),
                "segments": segments_copy,
                "completed_at": completed_at,
                **_compute_stats(segments_copy),
            },
            session_id,
        )
        print(f"✅ Analysis completed for session: {session_id}")

    except Exception as e:
        print(f"❌ Analysis error for session {session_id}: {e}")
        with sessions_lock:
            if session_id in active_sessions:
                active_sessions[session_id]["is_processing"] = False
                active_sessions[session_id]["status"] = "error"
                active_sessions[session_id]["error"] = str(e)
        _emit_to_session("analysis_error", {"session_id": session_id, "message": str(e)}, session_id)


@socketio.on("connect")
def handle_connect():
    print("🔌 WebSocket client connected")
    emit(
        "connected",
        {
            "message": "Connected to real-time fraud analysis server",
            "time": datetime.now().isoformat(),
            "status": "connected",
        },
    )


@socketio.on("register_session")
def handle_register_session(data):
    """Join session room and push full session snapshot for guaranteed sync."""
    session_id = (data or {}).get("session_id")
    if not session_id:
        emit("session_error", {"message": "Missing session_id"})
        return

    snapshot = _get_session_snapshot(session_id)
    if not snapshot:
        emit("session_error", {"session_id": session_id, "message": "Session not found"})
        return

    join_room(session_id)
    with sessions_lock:
        if session_id in active_sessions:
            active_sessions[session_id]["client_connected"] = True

    print(f"✅ Client registered for session: {session_id} (status={snapshot['status']}, segs={len(snapshot['segments'])})")
    emit("session_registered", {"session_id": session_id, "message": "Session registered successfully"})
    emit("session_sync", snapshot)


@socketio.on("live_audio_chunk")
def handle_live_audio_chunk(data):
    """Process a live microphone audio chunk in real time and emit prediction."""
    payload = data or {}
    session_id = payload.get("session_id")
    audio_b64 = payload.get("audio_base64")
    mime_type = payload.get("mime_type", "audio/webm")
    chunk_index = int(payload.get("chunk_index", 1))
    start_time = float(payload.get("start_time", (chunk_index - 1) * 4.0))
    end_time = float(payload.get("end_time", chunk_index * 4.0))

    if not session_id or not audio_b64:
        return

    with sessions_lock:
        session = active_sessions.get(session_id)
        if not session or session.get("stop_requested"):
            return

    def process_chunk():
        wav_path = None
        try:
            raw_bytes = base64.b64decode(audio_b64)
            wav_path, is_silence, actual_dur = audio_processor.decode_live_chunk_to_wav(raw_bytes, mime_type=mime_type)
            resolved_end = end_time if end_time > start_time else start_time + (actual_dur or 4.0)
            timestamp = f"{start_time:.1f}-{resolved_end:.1f}s"

            segment_data = _analyze_wav_and_build_segment(
                session_id=session_id,
                wav_path=wav_path or "",
                segment_id=chunk_index,
                start_time=start_time,
                end_time=resolved_end,
                timestamp=timestamp,
                is_silence=is_silence or wav_path is None,
            )

            with sessions_lock:
                if session_id in active_sessions:
                    active_sessions[session_id]["audio_duration"] = max(
                        active_sessions[session_id].get("audio_duration", 0.0), resolved_end
                    )
                    active_sessions[session_id]["total_segments"] = max(
                        active_sessions[session_id].get("total_segments", 0), chunk_index
                    )

            _record_and_emit_segment(session_id, segment_data)
        except Exception as e:
            print(f"❌ Live chunk error ({session_id} #{chunk_index}): {e}")
            _emit_to_session(
                "segment_error",
                {"session_id": session_id, "segment_number": chunk_index, "error": str(e)},
                session_id,
            )
        finally:
            if wav_path and os.path.exists(wav_path):
                try:
                    os.remove(wav_path)
                except OSError:
                    pass

    socketio.start_background_task(process_chunk)


@socketio.on("disconnect")
def handle_disconnect():
    print("🔌 WebSocket client disconnected")


@socketio.on("stop_analysis")
def handle_stop_analysis(data):
    session_id = (data or {}).get("session_id")
    if not session_id:
        return
    with sessions_lock:
        session = active_sessions.get(session_id)
        if not session:
            return
        session["stop_requested"] = True
        session["is_processing"] = False
        session["status"] = "completed" if session.get("mode") == "live" else "stopped"
        session["stopped_at"] = datetime.now().isoformat()

    _emit_to_session(
        "analysis_stopped",
        {
            "session_id": session_id,
            "message": "Analysis stopped",
            "stopped_at": datetime.now().isoformat(),
        },
        session_id,
    )
    print(f"⏹️ Stop requested via socket for session: {session_id}")


@app.route("/api/session/<session_id>", methods=["GET"])
def get_session_status(session_id):
    snapshot = _get_session_snapshot(session_id)
    if not snapshot:
        return jsonify({"error": "Session not found", "success": False}), 404
    return jsonify({"success": True, **snapshot})


@app.route("/api/session/<session_id>/audio", methods=["GET"])
def get_session_audio(session_id):
    """Serve uploaded audio so page refreshes can still play audio."""
    with sessions_lock:
        session = active_sessions.get(session_id)
        filepath = session.get("filepath") if session else None

    if not session or not filepath or not os.path.exists(filepath):
        return jsonify({"error": "Audio file not found", "success": False}), 404

    return send_file(filepath, conditional=True)


@app.route("/api/session/<session_id>/stop", methods=["POST"])
def stop_analysis(session_id):
    with sessions_lock:
        session = active_sessions.get(session_id)
        if not session:
            return jsonify({"error": "Session not found", "success": False}), 404
        session["stop_requested"] = True
        session["is_processing"] = False
        new_status = "completed" if session.get("mode") == "live" else "stopped"
        session["status"] = new_status
        now_iso = datetime.now().isoformat()
        session["stopped_at"] = now_iso
        if new_status == "completed":
            session["completed_at"] = now_iso

    _emit_to_session(
        "analysis_stopped",
        {
            "session_id": session_id,
            "message": "Analysis stopped",
            "stopped_at": now_iso,
        },
        session_id,
    )

    return jsonify(
        {
            "success": True,
            "session_id": session_id,
            "message": "Analysis stopped",
            "status": new_status,
            "stopped_at": now_iso,
        }
    )


@app.route("/api/session/<session_id>/results", methods=["GET"])
def get_results(session_id):
    with sessions_lock:
        session = active_sessions.get(session_id)
        if not session:
            return jsonify({"error": "Session not found", "success": False}), 404
        segments = list(session["segments"])
        status = session["status"]
        mode = session.get("mode", "upload")
        audio_duration = session.get("audio_duration", 0.0)
        segment_duration = session.get("segment_duration", DEFAULT_SEGMENT_DURATION)
        detected_language = session.get("detected_language")
        created_at = session.get("created_at")
        completed_at = session.get("completed_at")

    stats = _compute_stats(segments)
    return jsonify(
        {
            "success": True,
            "session_id": session_id,
            "mode": mode,
            "status": status,
            "audio_duration": audio_duration,
            "segment_duration": segment_duration,
            "detected_language": detected_language,
            "segments": segments,
            "created_at": created_at,
            "completed_at": completed_at,
            **stats,
        }
    )


@app.route("/api/sessions", methods=["GET"])
def list_sessions():
    """Return summary of recent sessions for history/recovery."""
    with sessions_lock:
        items = []
        for sid, s in active_sessions.items():
            stats = _compute_stats(s.get("segments", []))
            items.append(
                {
                    "session_id": sid,
                    "filename": s.get("filename"),
                    "mode": s.get("mode", "upload"),
                    "status": s.get("status"),
                    "detected_language": s.get("detected_language"),
                    "created_at": s.get("created_at"),
                    **stats,
                }
            )
    items.sort(key=lambda x: x.get("created_at") or "", reverse=True)
    return jsonify({"success": True, "sessions": items[:20]})


if __name__ == "__main__":
    print("=" * 60)
    print("🚀 Starting Real-Time Audio Fraud Detection Server v2.0...")
    print(f"📁 Upload folder: {app.config['UPLOAD_FOLDER']}")
    print(f"⚡ SocketIO async mode: {socketio.async_mode}")
    print(f"⏱️ Default segment duration: {DEFAULT_SEGMENT_DURATION}s")
    print(f"🎤 Whisper loaded: {transcription_service.model_name if transcription_service else False}")
    print(f"🔧 Fraud model loaded: {fraud_detection_service is not None and fraud_detection_service.model is not None}")
    print("=" * 60)
    print("📡 Server running at http://localhost:5000")
    print("📡 WebSocket running at ws://localhost:5000")
    print("=" * 60)

    socketio.run(app, host="0.0.0.0", port=5000, debug=False, use_reloader=False, allow_unsafe_werkzeug=True)
