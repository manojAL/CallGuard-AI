# **CallGuard AI: Real-Time Multilingual Fraud & Spam Call Detection System**

---

## **1. Detailed Complete Project Description**

**CallGuard AI** is a full-stack, real-time artificial intelligence web application designed to protect users from fraudulent, scam, and unsolicited spam phone calls across multiple languages. Because scammers frequently operate in regional or native languages (such as Tamil, Hindi, Telugu, Kannada, Malayalam, or mixed bilingual speech) and rely on high-pressure urgency tactics, traditional English-only or static keyword filters fail to catch threats in time.

CallGuard AI solves this by processing both **recorded call audio files** and **live microphone audio streams** in short, real-time intervals (defaulting to 5-second chunks for uploaded recordings and 4-second chunks for live microphone monitoring). As audio arrives, the backend automatically segments and normalizes the audio, detects the spoken language, transcribes the speech into text, translates non-English speech into English, and evaluates each segment using a hybrid machine-learning and rule-based risk engine.

For every analyzed interval, the system classifies the conversation into one of three categories—**Fraud**, **Spam**, or **Normal**—while computing class probabilities, an interpretable **0–100 Risk Score**, and specific **Red-Flag Indicators** (such as OTP/PIN requests, bank account suspension threats, KYC urgency, authority impersonation, remote-access tool requests, or promotional lottery offers). Results are streamed immediately over WebSockets to an interactive React dashboard where audio playback stays synchronized with live transcripts, translations, visual risk alerts, and an optional audio alarm chime. At the end of a call (or upon stopping early), the system generates an analytical report with a timeline risk chart, safety recommendations, and downloadable TXT/JSON logs.

### **Key Capabilities**

- **Dual Operating Modes:** Supports both pre-recorded call analysis (`MP3`, `WAV`, `M4A`, `OGG`, `OPUS`, `AAC`, `FLAC`, `WEBM`) and **Live Microphone Monitoring** for speakerphone or live call screening.
- **Multilingual Speech Recognition & Translation:** Automatically detects spoken language per chunk using OpenAI Whisper and translates it into English using Google Translate with an offline Whisper translation fallback.
- **Hybrid ML + Pattern Risk Engine:** Combines a trained Scikit-learn / Imbalanced-learn NLP pipeline (`CountVectorizer` + `SMOTE` + `LogisticRegression`) with rolling multi-segment context and curated fraud/spam indicator patterns.
- **Synchronized Real-Time Dashboard:** Keeps audio playback, progress bars, live transcription, English translation, and clickable seek-to-timestamp segment feeds synchronized, with automatic session recovery across page refreshes.
- **Crash-Resilient Architecture:** Uses thread-safe backend session locking, non-blocking threaded Socket.IO execution, FFmpeg audio transcoding fallbacks, React Error Boundaries, and HTTP polling fallback if WebSockets disconnect.

---

## **2. Tech Stack Used and Purpose**

### **A. Backend & AI/ML Stack (Python)**

| Technology / Library | Purpose in the Project |
|---|---|
| **Python 3.x** | Core backend programming language orchestrating audio processing, AI inference, and API services. |
| **Flask** | Lightweight HTTP REST API framework serving upload, analysis trigger, session status, audio streaming, live-start, and report endpoints. |
| **Flask-CORS** | Enables Cross-Origin Resource Sharing so the Vite frontend (`localhost:3000`) can communicate cleanly with the Flask backend (`localhost:5000`). |
| **Flask-SocketIO & python-socketio** (`threading` async mode) | Provides bidirectional, low-latency WebSocket communication (with polling fallback) for streaming live segment predictions, progress updates, and live microphone audio chunks. |
| **OpenAI Whisper** (`openai-whisper` + `PyTorch`) | Performs multilingual automatic speech recognition (ASR), automatic language identification, speech/no-speech probability scoring, and offline English translation fallback (`task="translate"`). |
| **FFmpeg** | Decodes and transcodes varied uploaded audio formats and live browser `MediaRecorder` WebM/Ogg/MP4 chunks into standardized 16 kHz mono WAV audio. |
| **Librosa & SoundFile & NumPy** | Loads audio waveforms at 16 kHz mono, slices recordings into fixed-duration chunks, computes RMS/peak energy for silence detection, and writes temporary WAV segment files. |
| **googletrans** | Translates transcribed non-English regional text (e.g., Tamil, Hindi, Telugu) into English for downstream classification and display. |
| **Scikit-learn, Imbalanced-learn & Joblib** | Loads and runs the pre-trained `fraud_call_detector_best_model.pkl` pipeline (`CountVectorizer` with 1–2 n-grams, `SMOTE`, and `LogisticRegression`) to predict fraud/spam probabilities. |
| **Python `threading` & `re`** | Ensures thread-safe session access (`sessions_lock`), serialized Whisper/ML model inference, and regex-based extraction of fraud and spam red-flag indicators. |
| **python-dotenv & Werkzeug** | Manages environment configuration (`.env` for `SECRET_KEY`, `MODEL_PATH`, `SEGMENT_DURATION`, `WHISPER_MODEL`) and sanitizes uploaded filenames via `secure_filename`. |

### **B. Frontend Stack (TypeScript / React)**

| Technology / Library | Purpose in the Project |
|---|---|
| **React 18 & TypeScript** | Builds a strongly typed, component-driven single-page application across Home, Call Analysis, Live Monitor, and Report views. |
| **Vite** | Fast development server (port `3000`) and production bundler with environment variable support (`VITE_BACKEND_URL`). |
| **Tailwind CSS & shadcn/ui (Radix UI)** | Provides the dark security-themed UI, glassmorphism cards, responsive layout, progress bars, buttons, and accessible primitives. |
| **Socket.IO Client (`socket.io-client`)** | Maintains persistent room-based WebSocket connections to receive `session_sync`, `analysis_progress`, `segment_update`, and `analysis_complete` events in real time. |
| **React Router DOM** | Manages client-side navigation between `/` (Home), `/analysis` (Synced Playback & Live Analysis), `/live` (Live Mic Monitor), and `/report` (Analytics Report). |
| **Recharts** | Renders the interactive timeline `AreaChart` on the Report page visualizing Fraud % and Spam % probabilities across call segments. |
| **Lucide React** | Provides crisp security, call, microphone, warning, and status iconography throughout the interface. |
| **Browser Web APIs** (`MediaDevices`, `MediaRecorder`, `AudioContext`, `Web Audio API`, `HTMLAudioElement`, `sessionStorage`, `Clipboard`, `Blob`) | Captures live microphone streams, computes real-time microphone input volume meters, plays synchronized call audio, generates fraud alert chimes, persists session IDs across refreshes, copies transcripts, and exports TXT/JSON reports. |

---

## **3. Processes Involved and How Each Process Works**

### **Process 1: Backend Initialization & Health Monitoring**

1. On server startup (`back-end/app.py`), Flask and Socket.IO initialize in `threading` async mode (preventing greenlet blocking crashes with PyTorch and FFmpeg).
2. `TranscriptionService` verifies FFmpeg availability, selects the Whisper model (`base` on CPU or `small` on CUDA, with automatic fallback down to `tiny`), and warms up the model into memory.
3. `FraudDetectionService` loads `fraud_call_detector_best_model.pkl` via `joblib.load`. If the model file is unavailable, the service degrades gracefully to rule-based detection without crashing the server.
4. The frontend Home page calls `GET /api/health` on load to verify backend readiness, loaded Whisper model, ML model status, and recent sessions (`GET /api/sessions`).

### **Process 2: Audio Upload, Validation & Segmentation**

1. When a user uploads a file, the frontend validates the file by MIME type or audio file extension and sends it via `POST /api/upload` (`multipart/form-data`).
2. The backend sanitizes the filename (`secure_filename`), generates a unique `session_id`, saves the file in `uploads/`, verifies non-zero size, and creates a thread-safe session record in `active_sessions`.
3. When analysis starts (`POST /api/analyze/<session_id>`), `AudioProcessor.segment_audio_with_metadata` loads the file at 16 kHz mono (falling back to FFmpeg transcoding if `librosa` cannot decode the container directly).
4. The waveform is divided into consecutive chunks (default `5.0` seconds; trailing fragments under `0.5` seconds are merged into the previous chunk). Each chunk stores exact `segment_id`, `start_time`, `end_time`, `timestamp`, `rms` energy, and `is_silence` flag so timeline synchronization never drifts.

### **Process 3: Live Microphone Capture & Streaming (Live Monitor Mode)**

1. When the user starts Live Monitor (`/live`), the frontend requests a session via `POST /api/live/start` and obtains microphone access via `navigator.mediaDevices.getUserMedia` with echo cancellation and noise suppression enabled.
2. An `AudioContext` `AnalyserNode` samples microphone frequency data on `requestAnimationFrame` to drive a real-time input level meter (`0–100%`).
3. A `MediaRecorder` cycle captures clean, self-contained 4-second audio blobs (stopping and restarting cleanly every `4000 ms` so every chunk includes valid container headers), encodes each blob to Base64, and emits it over Socket.IO via `live_audio_chunk`.
4. The backend decodes each Base64 chunk through FFmpeg (`decode_live_chunk_to_wav`) into a 16 kHz mono WAV file, checks RMS/peak silence thresholds, and passes speech chunks directly into the transcription and fraud detection pipeline.

### **Process 4: Multilingual Transcription, Hallucination Filtering & Translation**

1. Silent chunks bypass Whisper inference immediately and are emitted as `is_silence: true` timeline markers so the UI stays time-aligned without wasting CPU.
2. Non-silent chunks are passed (under a `threading.Lock`) to `whisper_model.transcribe(..., language=None, task="transcribe", condition_on_previous_text=False)`.
3. **Hallucination Guard:** The service inspects average `no_speech_prob` across Whisper segments and filters known short silence hallucinations (e.g., `"Thank you."`, `"Thanks for watching."`).
4. **Dual-Stage Translation:** If the detected language is not English (`lang_code != 'en'`), `googletrans` translates the text to English. If `googletrans` fails, times out, or returns untranslated text, the system automatically falls back to Whisper's offline `task="translate"` mode.

### **Process 5: Hybrid Fraud, Spam & Risk Classification**

1. The translated English text of the current chunk is combined with a rolling context window (the previous 2 speech segments) so multi-sentence scams spanning chunk boundaries are captured (`0.72 * current_segment + 0.28 * rolling_context`).
2. The text is passed through the Scikit-learn `imblearn` pipeline (`CountVectorizer` -> `LogisticRegression`) to obtain baseline suspicious probability.
3. Simultaneously, regex pattern extractors scan for **Fraud Patterns** (e.g., OTP/CVV/PIN requests, bank account suspension threats, KYC/Aadhaar urgency, police/RBI/customs impersonation, AnyDesk/TeamViewer remote access, high-urgency coercion) and **Spam Patterns** (e.g., limited-time offers, lottery/prize wins, pre-approved loans/credit limits, telemarketing prompts).
4. The service fuses ML probabilities with matched pattern signals to separate **Fraud**, **Spam**, and **Normal**, computes normalized probabilities (`fraud_probability`, `spam_probability`, `normal_probability`), calculates a `0–100` `risk_score`, and attaches human-readable `indicators` and `reason`.

### **Process 6: Real-Time Synchronization & Audio Playback Alignment**

1. Upon joining `/analysis?session=<id>`, the frontend connects via Socket.IO and emits `register_session`. The backend joins the client to a dedicated session room and immediately replies with `session_sync` containing all already-processed segments and current status.
2. As each new chunk finishes, the backend emits `segment_update` to the room. The frontend deduplicates segments by `segment_id` and updates both local state and `CallAnalysisContext`.
3. Once the first segment arrives, the frontend automatically starts playing the `<audio>` element (using a stable `URL.createObjectURL` blob or `/api/session/<id>/audio` on refresh) and matches the active transcript card by `currentTime >= startTime && currentTime < endTime`.
4. If the WebSocket disconnects temporarily, a 3-second HTTP polling fallback queries `/api/session/<id>/results` until connection recovers or analysis finishes.

### **Process 7: Report Generation & Export**

1. `CallAnalysisContext.generateReport()` filters out silent intervals (`isSilence === true`) so pauses do not dilute risk percentages, and computes fraud/spam/normal counts and percentages, average risk score, peak risk score, deduplicated red-flag indicators, and overall call verdict (`fraud`, `spam`, `suspicious`, or `normal`).
2. The `/report` page renders summary cards, an interactive Recharts timeline risk chart, safety recommendations, a copyable transcript log, and one-click `.txt` and `.json` downloads.

---

## **4. Detailed System Workflow**

The end-to-end data and execution pipeline flows as follows:

1. **Startup & Readiness Check:**
   - Backend loads Whisper, FFmpeg check, and ML model (`fraud_call_detector_best_model.pkl`) and exposes `/api/health`.
   - Frontend loads `/` (`Index.tsx`), polls `/api/health`, enables analysis controls, and displays any recent backend sessions from `/api/sessions`.

2. **Input Acquisition (Two Paths):**
   - *Path A — Recorded File:* User selects/drops an audio file and chooses a prediction interval (`5s`, `10s`, or `15s`). Frontend POSTs to `/api/upload` -> receives `session_id` -> navigates to `/analysis?session=<id>` -> frontend calls `POST /api/analyze/<session_id>`.
   - *Path B — Live Microphone:* User clicks **Live Mic Monitor** -> navigates to `/live` -> clicks **Start Live Monitor** -> frontend calls `POST /api/live/start` -> opens `MediaStream` and emits 4-second `live_audio_chunk` events via WebSocket.

3. **Background Chunk Processing Loop:**
   - Backend emits `analysis_started` -> iterates over chunks -> emits `analysis_progress`.
   - For each chunk: Silence Check -> (if speech) Whisper Transcription -> Language Identification -> English Translation (`googletrans` / Whisper fallback) -> Rolling Context + ML + Regex Fraud/Spam Classification -> Store in `active_sessions[session_id]` -> Emit `segment_update` to session room.

4. **Live UI Synchronization:**
   - Frontend receives `segment_update` -> updates Live Prediction Feed, Risk Score, Probabilities, Red-Flag Indicators, Original Transcript, and English Translation -> triggers Web Audio fraud alert chime if `classification === 'fraud'` -> synchronizes audio playback timestamp with active segment card.

5. **Completion, Stop, or Refresh Recovery:**
   - If the user clicks **Stop & Finish** / **End Call** (`POST /api/session/<id>/stop`), backend sets `stop_requested = True`, stops processing cleanly, and emits `analysis_stopped`.
   - If all chunks finish naturally, backend sets `status = 'completed'` and emits `analysis_complete`.
   - If the browser refreshes at `/analysis` or `/report`, the frontend reads `sessionId` from the URL/storage and recovers full segments and audio from `/api/session/<id>/results` and `/api/session/<id>/audio`.

6. **Final Report Delivery:**
   - `/report` aggregates speech segments, plots the Fraud vs. Spam timeline chart, lists detected red-flag indicators and safety recommendations, and allows copying the transcript or exporting `.txt` / `.json` reports.

---

## **5. Detailed Sequence of User Interaction**

### **Scenario A: Analyzing a Recorded Call File**

1. **Launch & Backend Verification:** User opens `http://localhost:3000`. The Home page displays a green status pill confirming the backend is online with Whisper and the ML model ready.
2. **File Selection & Configuration:** User drags and drops (or browses for) a call recording (e.g., an `.mp3`, `.wav`, or `.m4a` file) and selects a prediction interval (default `5s (Real-Time)`).
3. **Upload & Transition:** User clicks **Analyze Recording**. The file uploads to `/api/upload`, audio duration is measured, and the app navigates to `/analysis?session=<session_id>`.
4. **Live Synchronized Monitoring:**
   - The frontend connects via WebSocket, syncs the session, and starts backend analysis automatically.
   - As soon as the first 5-second segment is predicted, audio playback starts automatically (or the user can press **Play Audio** if browser autoplay is blocked).
   - While listening, the user sees the active **Original Language Transcription**, **English Translation**, **Fraud / Spam / Normal** badge, **Risk Score (0–100)**, probability breakdown, and any **Red-Flag Indicator** chips updating in sync with playback.
   - If fraud is detected, a high-risk alert banner appears at the top and a subtle alert chime sounds (toggleable via the bell icon).
   - The user can click any item in the **Live Prediction Feed** on the right to jump audio playback directly to that timestamp, or toggle **Following Live Feed** to watch the newest predicted segment immediately.
5. **Ending & Reviewing the Report:**
   - When the call audio finishes (and backend analysis is complete), or when the user clicks **View Report** / **Stop & Finish**, the app transitions to `/report?session=<session_id>`.
   - On the Report page, the user reviews the overall verdict banner (Safe / Spam / Suspicious / High Alert Fraud), segment statistics, the **Real-Time Risk Timeline** area chart, detected red-flag indicators, safety recommendations, and full segment-by-segment transcript log.
   - The user can click **Copy Transcript**, **Export JSON**, **Download TXT Report**, or **New Analysis** to return home.

### **Scenario B: Live Microphone Call Monitoring**

1. **Enter Live Mode:** From the Home page, the user clicks **Live Mic Monitor** to open `/live`.
2. **Start Streaming:** User clicks **Start Live Monitor** and grants browser microphone permission (for example, while placing an incoming phone call on speakerphone).
3. **Real-Time Alerts:** Every 4 seconds, the live input volume meter reacts to speech while the UI streams live transcriptions, English translations, `Fraud` / `Spam` / `Normal` status updates, risk scores, and a running chunk log.
4. **Stop & Export:** User clicks **Stop & View Report**, which stops the microphone stream, finalizes the live session on the backend, and opens `/report` with the full risk breakdown and downloadable report.

### **Scenario C: Resuming a Previous Session**

1. From the Home page's **Recent Analysis Sessions** panel, the user sees previously analyzed files or live sessions along with their speech segment counts and Fraud/Spam/Normal status.
2. The user clicks **Open** to reopen the synchronized player/analysis view or **Report** to jump straight to the analytical report.
