import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Shield,
  Download,
  Home,
  Phone,
  Ban,
  Lock,
  AlertOctagon,
  Smartphone,
  Building2,
  FileText,
  PieChart,
  CheckCircle,
  XCircle,
  AlertCircle,
  Copy,
  Check,
  Activity,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { useCallAnalysis } from '../context/CallAnalysisContext';
import { CallReport } from '@/types/callAnalysis';
import { BACKEND_URL, mapBackendSegment } from '@/lib/api';

const Report = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const {
    callData,
    sessionId,
    setSessionId,
    setSegmentsBulk,
    generateReport,
    resetAnalysis,
  } = useCallAnalysis();

  const [report, setReport] = useState<CallReport | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const reportSessionId =
    searchParams.get('session') || location.state?.sessionId || sessionId;

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      if (callData.segments.length > 0) {
        setReport(generateReport());
        return;
      }

      if (!reportSessionId) {
        navigate('/');
        return;
      }

      setIsLoading(true);
      try {
        const res = await fetch(
          `${BACKEND_URL}/api/session/${encodeURIComponent(reportSessionId)}/results`
        );
        if (!res.ok) throw new Error('Session not found');
        const data = await res.json();
        if (cancelled) return;

        if (!Array.isArray(data.segments) || data.segments.length === 0) {
          navigate('/');
          return;
        }

        const mapped = data.segments.map((s: any) =>
          mapBackendSegment(s, data.segment_duration || 5)
        );
        setSessionId(reportSessionId);
        setSegmentsBulk(mapped);
      } catch {
        if (!cancelled) navigate('/');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [
    callData.segments,
    reportSessionId,
    generateReport,
    navigate,
    setSegmentsBulk,
    setSessionId,
  ]);

  const chartData = useMemo(() => {
    if (!report) return [];
    return report.transcriptions.map((t) => ({
      name: `#${t.segmentId}`,
      timestamp: t.timestamp,
      fraud: Math.round(t.fraudProbability * 100),
      spam: Math.round(t.spamProbability * 100),
      risk: t.riskScore,
    }));
  }, [report]);

  const handleDownloadTxt = () => {
    if (!report) return;

    const reportContent = `
CALLGUARD AI — FRAUD & SPAM DETECTION REPORT
============================================
Generated: ${new Date().toLocaleString()}
Session ID: ${reportSessionId || 'N/A'}

SUMMARY
-------
Total Segments Analyzed: ${report.totalSegments}
Speech Segments Scored: ${report.speechSegments}
Fraudulent Segments: ${report.fraudulentSegments}
Spam Segments: ${report.spamSegments}
Normal Segments: ${report.normalSegments}
Average Risk Score: ${report.averageRiskScore}/100
Peak Risk Score: ${report.maxRiskScore}/100

PERCENTAGES
-----------
Fraud Content: ${report.fraudContentPercent.toFixed(1)}%
Spam Content: ${report.spamContentPercent.toFixed(1)}%
Normal Content: ${report.normalContentPercent.toFixed(1)}%
Total Suspicious: ${report.totalSuspiciousPercent.toFixed(1)}%

OVERALL CLASSIFICATION: ${report.overallClassification.toUpperCase()}

DETECTED INDICATORS
-------------------
${
  report.detectedIndicators.length > 0
    ? report.detectedIndicators
        .map((i) => `- [${i.category.toUpperCase()}] ${i.label} ("${i.matched}")`)
        .join('\n')
    : 'None'
}

TRANSCRIPTION LOG
-----------------
${report.transcriptions
  .map(
    (t) => `
Segment ${t.segmentId} (${t.timestamp}) [${t.classification.toUpperCase()} | Risk ${t.riskScore}/100]:
Original: ${t.original}
Translation: ${t.translated}`
  )
  .join('\n')}

SAFETY RECOMMENDATIONS
----------------------
1. HANG UP IMMEDIATELY if fraud is suspected
2. Do NOT share OTP, CVV, PIN, passwords, or Aadhaar/PAN details
3. Never install remote screen-sharing apps (AnyDesk, TeamViewer) for callers
4. Report to cyber crime authorities immediately
5. Block the caller number
6. Contact your bank if financial details were discussed
    `.trim();

    const blob = new Blob([reportContent], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fraud-detection-report-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadJson = () => {
    if (!report) return;
    const blob = new Blob(
      [
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            sessionId: reportSessionId,
            report,
          },
          null,
          2
        ),
      ],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fraud-detection-report-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyTranscript = async () => {
    if (!report) return;
    const text = report.transcriptions
      .map(
        (t) =>
          `[${t.timestamp}] (${t.classification.toUpperCase()}) ${t.translated}`
      )
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleNewAnalysis = () => {
    resetAnalysis();
    navigate('/');
  };

  if (isLoading || !report) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const isFraud = report.overallClassification === 'fraud';
  const isSpam = report.overallClassification === 'spam';
  const isSuspicious = report.overallClassification === 'suspicious';
  const isDangerous = isFraud || isSuspicious;

  return (
    <div className="min-h-screen bg-background relative overflow-hidden">
      <div
        className={`absolute inset-0 ${
          isFraud
            ? 'bg-[radial-gradient(ellipse_at_top,hsl(0_84%_60%/0.2),transparent_50%)]'
            : isSpam || isSuspicious
            ? 'bg-[radial-gradient(ellipse_at_top,hsl(38_92%_50%/0.15),transparent_50%)]'
            : 'bg-[radial-gradient(ellipse_at_top,hsl(142_76%_45%/0.1),transparent_50%)]'
        }`}
      />

      <div className="relative z-10 container mx-auto px-4 py-8 max-w-4xl">
        {/* Top Banner */}
        {isDangerous && (
          <Card
            className={`mb-8 border-2 ${
              isFraud ? 'border-destructive glow-fraud' : 'border-[hsl(38_92%_50%)]'
            }`}
          >
            <CardContent className="p-6">
              <div className="flex items-center justify-between flex-wrap gap-4">
                <div className="flex items-center gap-4">
                  <div
                    className={`p-4 rounded-2xl ${
                      isFraud ? 'bg-destructive/20' : 'bg-[hsl(38_92%_50%/0.2)]'
                    }`}
                  >
                    <AlertOctagon
                      className={`w-10 h-10 ${
                        isFraud ? 'text-destructive' : 'text-[hsl(38_92%_50%)]'
                      }`}
                    />
                  </div>
                  <div>
                    <h1
                      className={`text-2xl font-bold ${
                        isFraud ? 'text-destructive' : 'text-[hsl(38_92%_50%)]'
                      }`}
                    >
                      HIGH ALERT: {isFraud ? 'FRAUD' : 'SUSPICIOUS'} CALL DETECTED
                    </h1>
                    <p className="text-muted-foreground mt-1">
                      {isFraud
                        ? 'Strong fraud indicators detected. Do not share OTPs, banking credentials, or money.'
                        : 'Suspicious patterns were detected in parts of this call. Exercise caution.'}
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-xs text-muted-foreground">Peak Risk</p>
                  <p className="text-2xl font-bold text-destructive">
                    {report.maxRiskScore}/100
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {isSpam && (
          <Card className="mb-8 border-2 border-[hsl(38_92%_50%/0.6)] glow-spam">
            <CardContent className="p-6">
              <div className="flex items-center justify-between flex-wrap gap-4">
                <div className="flex items-center gap-4">
                  <div className="p-4 rounded-2xl bg-[hsl(38_92%_50%/0.2)]">
                    <AlertCircle className="w-10 h-10 text-[hsl(38_92%_50%)]" />
                  </div>
                  <div>
                    <h1 className="text-2xl font-bold text-[hsl(38_92%_50%)]">
                      SPAM / TELEMARKETING CALL DETECTED
                    </h1>
                    <p className="text-muted-foreground mt-1">
                      This call contains unsolicited promotional offers or spam patterns.
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-xs text-muted-foreground">Peak Risk</p>
                  <p className="text-2xl font-bold text-[hsl(38_92%_50%)]">
                    {report.maxRiskScore}/100
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {!isDangerous && !isSpam && (
          <Card className="mb-8 border-2 border-primary/50 glow-primary">
            <CardContent className="p-6">
              <div className="flex items-center justify-between flex-wrap gap-4">
                <div className="flex items-center gap-4">
                  <div className="p-4 rounded-2xl bg-primary/20">
                    <Shield className="w-10 h-10 text-primary" />
                  </div>
                  <div>
                    <h1 className="text-2xl font-bold text-primary">
                      Call Appears Safe
                    </h1>
                    <p className="text-muted-foreground mt-1">
                      No significant fraudulent or spam content was detected in this call.
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-xs text-muted-foreground">Avg Risk</p>
                  <p className="text-2xl font-bold text-primary">
                    {report.averageRiskScore}/100
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Statistics Grid */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
          <Card className="glass-card">
            <CardContent className="p-4 text-center">
              <FileText className="w-6 h-6 mx-auto mb-2 text-muted-foreground" />
              <p className="text-3xl font-bold">{report.speechSegments || report.totalSegments}</p>
              <p className="text-sm text-muted-foreground">Speech Segments</p>
            </CardContent>
          </Card>
          <Card className="glass-card border-destructive/30">
            <CardContent className="p-4 text-center">
              <XCircle className="w-6 h-6 mx-auto mb-2 text-destructive" />
              <p className="text-3xl font-bold text-destructive">
                {report.fraudulentSegments}
              </p>
              <p className="text-sm text-muted-foreground">Fraudulent</p>
            </CardContent>
          </Card>
          <Card className="glass-card border-[hsl(38_92%_50%/0.3)]">
            <CardContent className="p-4 text-center">
              <AlertCircle className="w-6 h-6 mx-auto mb-2 text-[hsl(38_92%_50%)]" />
              <p className="text-3xl font-bold text-[hsl(38_92%_50%)]">
                {report.spamSegments}
              </p>
              <p className="text-sm text-muted-foreground">Spam</p>
            </CardContent>
          </Card>
          <Card className="glass-card border-primary/30">
            <CardContent className="p-4 text-center">
              <CheckCircle className="w-6 h-6 mx-auto mb-2 text-primary" />
              <p className="text-3xl font-bold text-primary">
                {report.normalSegments}
              </p>
              <p className="text-sm text-muted-foreground">Normal</p>
            </CardContent>
          </Card>
        </div>

        {/* Timeline Risk Chart */}
        {chartData.length > 0 && (
          <Card className="glass-card mb-8">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <Activity className="w-5 h-5 text-primary" />
                Real-Time Risk Timeline (%)
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(220 14% 22%)" />
                    <XAxis dataKey="name" stroke="hsl(215 20% 60%)" fontSize={12} />
                    <YAxis domain={[0, 100]} stroke="hsl(215 20% 60%)" fontSize={12} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'hsl(220 18% 10%)',
                        borderColor: 'hsl(220 14% 25%)',
                        borderRadius: '0.5rem',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="fraud"
                      name="Fraud %"
                      stroke="hsl(0 84% 60%)"
                      fill="hsl(0 84% 60% / 0.25)"
                    />
                    <Area
                      type="monotone"
                      dataKey="spam"
                      name="Spam %"
                      stroke="hsl(38 92% 50%)"
                      fill="hsl(38 92% 50% / 0.2)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Detected Red-Flag Indicators */}
        {report.detectedIndicators.length > 0 && (
          <Card className="glass-card mb-8">
            <CardHeader>
              <CardTitle className="text-lg">Detected Red-Flag Indicators</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {report.detectedIndicators.map((ind, i) => (
                <span
                  key={i}
                  className={`text-xs px-3 py-1.5 rounded-full font-medium border ${
                    ind.category === 'fraud'
                      ? 'bg-destructive/10 text-destructive border-destructive/30'
                      : 'bg-[hsl(38_92%_50%/0.1)] text-[hsl(38_92%_50%)] border-[hsl(38_92%_50%/0.3)]'
                  }`}
                >
                  {ind.label} (&ldquo;{ind.matched}&rdquo;)
                </span>
              ))}
            </CardContent>
          </Card>
        )}

        {/* Content Analysis */}
        <Card className="glass-card mb-8">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <PieChart className="w-5 h-5" />
              Content Analysis
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-destructive" />
                  Fraud Content
                </span>
                <span className="font-semibold text-destructive">
                  {report.fraudContentPercent.toFixed(1)}%
                </span>
              </div>
              <Progress
                value={report.fraudContentPercent}
                className="h-3 [&>div]:bg-destructive"
              />
            </div>

            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-[hsl(38_92%_50%)]" />
                  Spam Content
                </span>
                <span className="font-semibold text-[hsl(38_92%_50%)]">
                  {report.spamContentPercent.toFixed(1)}%
                </span>
              </div>
              <Progress
                value={report.spamContentPercent}
                className="h-3 [&>div]:bg-[hsl(38_92%_50%)]"
              />
            </div>

            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-primary" />
                  Normal Content
                </span>
                <span className="font-semibold text-primary">
                  {report.normalContentPercent.toFixed(1)}%
                </span>
              </div>
              <Progress value={report.normalContentPercent} className="h-3" />
            </div>

            <div className="pt-4 border-t border-border flex justify-between items-center">
              <span className="font-semibold">Total Suspicious Content</span>
              <span
                className={`text-2xl font-bold ${
                  report.totalSuspiciousPercent > 50
                    ? 'text-destructive'
                    : report.totalSuspiciousPercent > 20
                    ? 'text-[hsl(38_92%_50%)]'
                    : 'text-primary'
                }`}
              >
                {report.totalSuspiciousPercent.toFixed(1)}%
              </span>
            </div>
          </CardContent>
        </Card>

        {/* Safety Recommendations */}
        {(isDangerous || isSpam) && (
          <Card className="glass-card mb-8 border-destructive/30">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-destructive">
                <AlertTriangle className="w-5 h-5" />
                Safety Recommendations
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3">
                {[
                  { icon: Phone, text: 'HANG UP IMMEDIATELY if you suspect fraud' },
                  { icon: Ban, text: 'Do NOT share personal details, Aadhaar, or PAN' },
                  { icon: Lock, text: 'Never provide OTP, CVV, ATM PIN, or passwords' },
                  { icon: AlertOctagon, text: 'Report to cyber crime authorities immediately' },
                  { icon: Smartphone, text: 'Block the caller number' },
                  { icon: Building2, text: 'Alert your bank if financial details were discussed' },
                ].map((item, index) => (
                  <div
                    key={index}
                    className="flex items-center gap-3 p-3 rounded-lg bg-destructive/5 border border-destructive/10"
                  >
                    <item.icon className="w-5 h-5 text-destructive shrink-0" />
                    <span className="font-medium text-sm">{item.text}</span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        {/* Transcription Log */}
        <Card className="glass-card mb-8">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Transcription &amp; Translation Log</CardTitle>
            <Button variant="outline" size="sm" onClick={handleCopyTranscript}>
              {copied ? (
                <>
                  <Check className="w-4 h-4 mr-1.5 text-primary" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4 mr-1.5" />
                  Copy Transcript
                </>
              )}
            </Button>
          </CardHeader>
          <CardContent>
            <div className="space-y-3 max-h-80 overflow-y-auto">
              {report.transcriptions.map((t) => (
                <div
                  key={t.segmentId}
                  className={`p-3 rounded-lg border-l-4 ${
                    t.classification === 'fraud'
                      ? 'bg-destructive/5 border-destructive'
                      : t.classification === 'spam'
                      ? 'bg-[hsl(38_92%_50%/0.05)] border-[hsl(38_92%_50%)]'
                      : 'bg-muted/30 border-primary/30'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-muted">
                        Segment {t.segmentId} ({t.timestamp})
                      </span>
                      <span
                        className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                          t.classification === 'fraud'
                            ? 'bg-destructive/10 text-destructive'
                            : t.classification === 'spam'
                            ? 'bg-[hsl(38_92%_50%/0.1)] text-[hsl(38_92%_50%)]'
                            : 'bg-primary/10 text-primary'
                        }`}
                      >
                        {t.classification.toUpperCase()}
                      </span>
                    </div>
                    <span className="text-xs text-muted-foreground">
                      Risk: {t.riskScore}/100
                    </span>
                  </div>
                  <p className="text-sm text-muted-foreground mb-1">{t.original}</p>
                  <p className="text-sm font-medium">{t.translated}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Actions */}
        <div className="flex flex-col sm:flex-row gap-3">
          <Button
            variant="outline"
            size="lg"
            className="flex-1"
            onClick={handleNewAnalysis}
          >
            <Home className="w-5 h-5 mr-2" />
            New Analysis
          </Button>
          <Button
            variant="secondary"
            size="lg"
            className="flex-1"
            onClick={handleDownloadJson}
          >
            <Download className="w-5 h-5 mr-2" />
            Export JSON
          </Button>
          <Button
            size="lg"
            className="flex-1 glow-primary"
            onClick={handleDownloadTxt}
          >
            <Download className="w-5 h-5 mr-2" />
            Download TXT Report
          </Button>
        </div>
      </div>
    </div>
  );
};

export default Report;
