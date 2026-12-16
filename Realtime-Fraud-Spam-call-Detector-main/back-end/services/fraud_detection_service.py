import os
import re
import threading
import warnings
from typing import Dict, List

import joblib


class FraudDetectionService:
    FRAUD_PATTERNS = [
        ("OTP / PIN / Password Request", r"\b(otp|one[\s-]time[\s-]password|cvv|pin\s*number|atm\s*pin|mpin|upi\s*pin|password|passcode)\b"),
        ("Bank / Account Threat", r"\b(bank\s*account|account\s*(will\s*be\s*)?(blocked|suspended|frozen|closed|deactivated)|unauthorized\s*transaction|debit\s*card|credit\s*card)\b"),
        ("KYC / Verification Urgency", r"\b(kyc|aadhaar|aadhar|pan\s*card|verify\s*your\s*(account|identity|details)|update\s*kyc|sim\s*(card\s*)?(block|deactivat))\b"),
        ("Authority / Legal Impersonation", r"\b(police|cyber\s*crime|arrest\s*warrant|legal\s*action|court\s*notice|customs|narcotics|income\s*tax|irs|rbi|reserve\s*bank|sebi|cbi|fedex\s*parcel)\b"),
        ("Coerced Payment / Remote Access", r"\b(wire\s*transfer|gift\s*card|anydesk|teamviewer|quick\s*support|share\s*your\s*screen|transfer\s*(the\s*)?(money|amount|funds)|pay\s*(a\s*)?(fine|penalty)|processing\s*fee|registration\s*fee)\b"),
        ("High Urgency Pressure", r"\b(immediately|right\s*now|within\s*\d+\s*(minute|hour)|last\s*warning|urgent\s*action|expire\s*today)\b"),
    ]

    SPAM_PATTERNS = [
        ("Promotional / Limited Offer", r"\b(limited\s*time\s*offer|special\s*offer|exclusive\s*(offer|deal)|discount|cashback|sale|promo\s*code|flat\s*\d+%\s*off)\b"),
        ("Prize / Lottery Claim", r"\b(congratulations|winner|won\s*(a\s*)?(prize|lottery|reward|car|iphone)|lucky\s*draw|claim\s*your\s*(prize|reward))\b"),
        ("Unsolicited Financial Marketing", r"\b(pre[\s-]*approved|personal\s*loan|credit\s*limit|new\s*credit\s*card|insurance\s*policy|zero\s*interest|guaranteed\s*return|investment\s*opportunity)\b"),
        ("Telemarketing / Subscription", r"\b(calling\s*from\s*(customer\s*care|marketing|sales)|upgrade\s*your\s*plan|subscription|renew\s*your|press\s*\d\s*to)\b"),
    ]

    def __init__(self, model_path: str):
        self.model = None
        self.model_path = model_path
        self._lock = threading.Lock()
        self.load_model()

    def load_model(self):
        """Load the fraud detection model safely."""
        try:
            if os.path.exists(self.model_path):
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore")
                    self.model = joblib.load(self.model_path)
                print(f"✅ Fraud detection model loaded from {self.model_path}")
            else:
                print(f"⚠️ Model file not found at {self.model_path}; running with rule-based fallback")
                self.model = None
        except Exception as e:
            print(f"⚠️ Error loading model ({e}); running with rule-based fallback")
            self.model = None

    def _extract_indicators(self, text: str) -> List[Dict[str, str]]:
        lowered = text.lower()
        indicators: List[Dict[str, str]] = []
        seen = set()

        for label, pattern in self.FRAUD_PATTERNS:
            match = re.search(pattern, lowered)
            if match and label not in seen:
                seen.add(label)
                indicators.append({"label": label, "matched": match.group(0), "category": "fraud"})

        for label, pattern in self.SPAM_PATTERNS:
            match = re.search(pattern, lowered)
            if match and label not in seen:
                seen.add(label)
                indicators.append({"label": label, "matched": match.group(0), "category": "spam"})

        return indicators

    def _predict_ml_probs(self, text: str) -> Dict[str, float]:
        if not self.model or not text.strip():
            return {"fraud_raw": 0.0, "spam_raw": 0.0, "normal_raw": 1.0, "binary": True}

        with self._lock:
            probabilities = self.model.predict_proba([text])[0]

        if len(probabilities) == 2:
            return {
                "fraud_raw": float(probabilities[1]),
                "spam_raw": 0.0,
                "normal_raw": float(probabilities[0]),
                "binary": True,
            }

        return {
            "fraud_raw": float(probabilities[1]) if len(probabilities) > 1 else 0.0,
            "spam_raw": float(probabilities[2]) if len(probabilities) > 2 else 0.0,
            "normal_raw": float(probabilities[0]),
            "binary": False,
        }

    def predict(self, text: str, context_text: str = "") -> Dict:
        """Predict whether text is fraud, spam, or normal with confidence and risk indicators."""
        cleaned = (text or "").strip()
        if not cleaned:
            return {
                "classification": "normal",
                "fraud_probability": 0.0,
                "spam_probability": 0.0,
                "normal_probability": 1.0,
                "risk_score": 0,
                "indicators": [],
                "reason": "No speech content to analyze",
                "success": True,
            }

        try:
            seg_probs = self._predict_ml_probs(cleaned)
            combined_text = f"{context_text.strip()} {cleaned}".strip() if context_text.strip() else cleaned

            if context_text.strip() and context_text.strip() != cleaned:
                ctx_probs = self._predict_ml_probs(combined_text)
                ml_suspicious = 0.72 * seg_probs["fraud_raw"] + 0.28 * ctx_probs["fraud_raw"]
                ml_spam = 0.72 * seg_probs["spam_raw"] + 0.28 * ctx_probs["spam_raw"]
            else:
                ml_suspicious = seg_probs["fraud_raw"]
                ml_spam = seg_probs["spam_raw"]

            indicators = self._extract_indicators(cleaned)
            fraud_hits = [ind for ind in indicators if ind["category"] == "fraud"]
            spam_hits = [ind for ind in indicators if ind["category"] == "spam"]

            if seg_probs["binary"] or self.model is None:
                # Calibrate binary model + keyword signals into 3 classes: fraud, spam, normal
                fraud_boost = min(0.35, 0.16 * len(fraud_hits))
                spam_boost = min(0.30, 0.15 * len(spam_hits))

                if self.model is None:
                    base_fraud = min(0.95, 0.32 * len(fraud_hits))
                    base_spam = min(0.90, 0.28 * len(spam_hits))
                elif fraud_hits and not spam_hits:
                    base_fraud = min(0.99, max(ml_suspicious, 0.50) + fraud_boost)
                    base_spam = max(0.0, min(0.25, ml_suspicious * 0.25))
                elif spam_hits and not fraud_hits:
                    base_spam = min(0.96, max(ml_suspicious * 0.85, 0.48) + spam_boost)
                    base_fraud = min(0.35, ml_suspicious * 0.25)
                elif fraud_hits and spam_hits:
                    base_fraud = min(0.98, ml_suspicious + fraud_boost)
                    base_spam = min(0.50, 0.20 + spam_boost * 0.5)
                else:
                    # Pure ML signal without explicit regex hits
                    if ml_suspicious >= 0.72:
                        base_fraud = ml_suspicious
                        base_spam = (1.0 - ml_suspicious) * 0.35
                    elif ml_suspicious >= 0.45:
                        base_spam = ml_suspicious
                        base_fraud = ml_suspicious * 0.35
                    else:
                        base_fraud = ml_suspicious * 0.45
                        base_spam = ml_suspicious * 0.55

                # Normalize probabilities cleanly so they are meaningful and sum <= 1.0
                if base_fraud >= 0.60 or (len(fraud_hits) >= 1 and base_fraud >= 0.52):
                    classification = "fraud"
                    fraud_prob = min(0.99, base_fraud)
                    spam_prob = min(1.0 - fraud_prob, base_spam * 0.35)
                    normal_prob = max(0.0, 1.0 - fraud_prob - spam_prob)
                elif base_spam >= 0.45 or (len(spam_hits) >= 1 and base_spam >= 0.40):
                    classification = "spam"
                    spam_prob = min(0.98, base_spam)
                    fraud_prob = min(1.0 - spam_prob, base_fraud * 0.5)
                    normal_prob = max(0.0, 1.0 - spam_prob - fraud_prob)
                else:
                    classification = "normal"
                    fraud_prob = min(0.45, base_fraud)
                    spam_prob = min(0.45, base_spam)
                    normal_prob = max(0.0, 1.0 - fraud_prob - spam_prob)
            else:
                fraud_prob = ml_suspicious
                spam_prob = ml_spam
                normal_prob = max(0.0, 1.0 - fraud_prob - spam_prob)
                if fraud_prob >= 0.55 or len(fraud_hits) >= 2:
                    classification = "fraud"
                elif spam_prob >= 0.50 or len(spam_hits) >= 2:
                    classification = "spam"
                else:
                    classification = "normal"

            risk_score = int(round(min(100.0, max(0.0, (fraud_prob * 100.0) + (spam_prob * 55.0)))))
            if classification == "fraud":
                risk_score = max(risk_score, 65)
            elif classification == "spam":
                risk_score = max(risk_score, 40)

            if indicators:
                labels = ", ".join(ind["label"] for ind in indicators[:3])
                reason = f"Detected signals: {labels}"
            elif classification == "fraud":
                reason = "High-risk linguistic pattern matched trained fraud classifier"
            elif classification == "spam":
                reason = "Promotional or unsolicited call pattern detected"
            else:
                reason = "Conversation appears normal with no suspicious indicators"

            return {
                "classification": classification,
                "fraud_probability": round(float(fraud_prob), 4),
                "spam_probability": round(float(spam_prob), 4),
                "normal_probability": round(float(normal_prob), 4),
                "risk_score": risk_score,
                "indicators": indicators,
                "reason": reason,
                "success": True,
            }

        except Exception as e:
            print(f"❌ Prediction error: {e}")
            return {
                "classification": "normal",
                "fraud_probability": 0.0,
                "spam_probability": 0.0,
                "normal_probability": 1.0,
                "risk_score": 0,
                "indicators": [],
                "reason": f"Prediction fallback: {e}",
                "success": False,
            }
