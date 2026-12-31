import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  AlertCircle,
  AudioWaveform,
  Captions,
  Check,
  Download,
  GitCompareArrows,
  Loader2,
  Mic,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
} from "lucide-react";

type Provider = "edge" | "kokoro" | "piper";

interface VoiceOption {
  id: string;
  label: string;
  locale: string;
  gender: string;
  name: string;
  provider: Provider;
}

interface CompareResult {
  voice: VoiceOption;
  audioUrl: string | null;
  error: string | null;
  loading: boolean;
}

interface GeneratedSnapshot {
  text: string;
  voiceId: string;
  provider: Provider;
  rate: number;
  pitch: number;
}

const API_BASE =
  ((import.meta as { env?: { VITE_API_URL?: string } }).env?.VITE_API_URL ?? "").replace(/\/$/, "");

const QUICK_LANGUAGES = [
  { code: "ALL", label: "All" },
  { code: "MULTILINGUAL", label: "Multilingual" },
  { code: "en-US", label: "English US" },
  { code: "en-GB", label: "English UK" },
  { code: "en-IN", label: "English India" },
  { code: "hi-IN", label: "Hindi" },
  { code: "es-ES", label: "Spanish" },
  { code: "fr-FR", label: "French" },
  { code: "ja-JP", label: "Japanese" },
] as const;

const GENDERS = ["All", "Female", "Male"] as const;

const PROVIDERS: Array<{ value: "all" | Provider; label: string }> = [
  { value: "all", label: "All" },
  { value: "edge", label: "Edge" },
  { value: "kokoro", label: "Kokoro" },
  { value: "piper", label: "Piper" },
];

const PROVIDER_BADGE_STYLES: Record<Provider, string> = {
  edge: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
  kokoro: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  piper: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
};

const PROVIDER_LABELS: Record<Provider, string> = {
  edge: "Edge",
  kokoro: "Kokoro",
  piper: "Piper",
};

const DEFAULT_SAMPLE_SCRIPT =
  "Welcome to Voice Studio. Transform any script into natural, studio-grade neural voiceovers in seconds with adjustable pacing, pitch control, and instant subtitle exports.";

function formatSignedRate(value: number): string {
  return value >= 0 ? `+${value}%` : `${value}%`;
}

function formatSignedPitch(value: number): string {
  return value >= 0 ? `+${value}Hz` : `${value}Hz`;
}

function extractFirstSentence(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return "";
  }
  const match = trimmed.match(/^.+?[.!?।。！？]+(?=\s|$)/s);
  if (match && match[0].trim().length >= 8) {
    return match[0].trim();
  }
  const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? trimmed;
  if (firstLine.length <= 180) {
    return firstLine;
  }
  const sliced = firstLine.slice(0, 180);
  const lastSpace = sliced.lastIndexOf(" ");
  return (lastSpace > 60 ? sliced.slice(0, lastSpace) : sliced).trim();
}

function formatDurationEstimate(words: number, ratePercent: number): string {
  if (words === 0) {
    return "0s";
  }
  const speedMultiplier = Math.max(0.5, 1 + ratePercent / 100);
  const totalSeconds = Math.max(1, Math.round((words / (150 * speedMultiplier)) * 60));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  if (mins === 0) {
    return `~${secs}s`;
  }
  return `~${mins}m ${secs.toString().padStart(2, "0")}s`;
}

async function extractErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const data = (await response.json()) as { detail?: string | Array<{ msg?: string }> };
      if (typeof data.detail === "string" && data.detail.trim()) {
        return data.detail;
      }
      if (Array.isArray(data.detail) && data.detail[0]?.msg) {
        return data.detail[0].msg;
      }
    }
    const text = await response.text();
    if (text.trim()) {
      return text.trim();
    }
  } catch {
    return fallback;
  }
  return fallback;
}

export default function VoiceStudio() {
  const scriptId = useId();
  const scriptStatsId = useId();
  const searchInputId = useId();
  const localeSelectId = useId();
  const speedSliderId = useId();
  const pitchSliderId = useId();

  const [script, setScript] = useState<string>(DEFAULT_SAMPLE_SCRIPT);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [voicesLoading, setVoicesLoading] = useState<boolean>(true);
  const [voicesError, setVoicesError] = useState<string | null>(null);

  const [selectedLang, setSelectedLang] = useState<string>("ALL");
  const [selectedGender, setSelectedGender] = useState<(typeof GENDERS)[number]>("All");
  const [selectedProvider, setSelectedProvider] = useState<"all" | Provider>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>("");
  const [compareVoiceIds, setCompareVoiceIds] = useState<string[]>([]);

  const [rate, setRate] = useState<number>(0);
  const [pitch, setPitch] = useState<number>(0);

  const [isGeneratingAudio, setIsGeneratingAudio] = useState<boolean>(false);
  const [isGeneratingSrt, setIsGeneratingSrt] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioExt, setAudioExt] = useState<"mp3" | "wav">("mp3");
  const [generatedVoiceLabel, setGeneratedVoiceLabel] = useState<string>("");
  const [generatedSnapshot, setGeneratedSnapshot] = useState<GeneratedSnapshot | null>(null);

  const [compareOpen, setCompareOpen] = useState<boolean>(false);
  const [compareSentence, setCompareSentence] = useState<string>("");
  const [compareResults, setCompareResults] = useState<CompareResult[]>([]);
  const [isComparing, setIsComparing] = useState<boolean>(false);

  const audioUrlRef = useRef<string | null>(null);
  const compareUrlsRef = useRef<string[]>([]);

  const revokeAudioUrl = useCallback(() => {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
  }, []);

  const revokeCompareUrls = useCallback(() => {
    for (const url of compareUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    compareUrlsRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      revokeAudioUrl();
      revokeCompareUrls();
    };
  }, [revokeAudioUrl, revokeCompareUrls]);

  const loadVoices = useCallback(async () => {
    setVoicesLoading(true);
    setVoicesError(null);
    try {
      const response = await fetch(`${API_BASE}/api/voices`);
      if (!response.ok) {
        const message = await extractErrorMessage(response, "Failed to load neural voices.");
        throw new Error(message);
      }
      const rawData = (await response.json()) as Array<Omit<VoiceOption, "provider"> & { provider?: Provider }>;
      const data: VoiceOption[] = rawData.map((item) => ({
        ...item,
        provider: item.provider ?? "edge",
      }));
      setVoices(data);

      if (data.length > 0) {
        const preferred =
          data.find((v) => v.id === "en-US-AvaMultilingualNeural") ??
          data.find((v) => v.id === "en-US-AriaNeural") ??
          data.find((v) => v.locale === "en-US") ??
          data[0];

        setSelectedVoiceId((current) =>
          current && data.some((v) => v.id === current) ? current : preferred.id
        );

        const defaultCompareCandidates = [
          preferred.id,
          data.find((v) => v.locale === "en-US" && v.gender === "Male")?.id,
          data.find((v) => v.locale === "en-GB" && v.gender === "Female")?.id,
          data.find((v) => v.locale === "en-IN")?.id,
        ].filter((id): id is string => Boolean(id));

        const uniqueCompare = Array.from(new Set(defaultCompareCandidates)).slice(0, 4);
        if (uniqueCompare.length < 3) {
          for (const candidate of data) {
            if (!uniqueCompare.includes(candidate.id)) {
              uniqueCompare.push(candidate.id);
            }
            if (uniqueCompare.length >= 4) {
              break;
            }
          }
        }
        setCompareVoiceIds((current) => (current.length > 0 ? current : uniqueCompare));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not connect to Voice Studio backend.";
      setVoicesError(message);
    } finally {
      setVoicesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadVoices();
  }, [loadVoices]);

  const availableLocales = useMemo(() => {
    const map = new Map<string, string>();
    for (const voice of voices) {
      if (!map.has(voice.locale)) {
        const parenMatch = voice.label.match(/—\s*(.+?)\s*\((?:Male|Female|Neutral)\)$/i);
        map.set(voice.locale, parenMatch?.[1] ?? voice.locale);
      }
    }
    return Array.from(map.entries())
      .map(([code, name]) => ({ code, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [voices]);

  const filteredVoices = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    return voices.filter((voice) => {
      if (selectedProvider !== "all" && voice.provider !== selectedProvider) {
        return false;
      }
      if (selectedLang === "MULTILINGUAL") {
        if (!voice.id.toLowerCase().includes("multilingual")) {
          return false;
        }
      } else if (
        selectedLang !== "ALL" &&
        !voice.locale.toLowerCase().startsWith(selectedLang.toLowerCase())
      ) {
        return false;
      }
      if (selectedGender !== "All" && voice.gender.toLowerCase() !== selectedGender.toLowerCase()) {
        return false;
      }
      if (normalizedQuery) {
        const haystack = `${voice.name} ${voice.label} ${voice.locale} ${voice.id} ${voice.provider}`.toLowerCase();
        if (!haystack.includes(normalizedQuery)) {
          return false;
        }
      }
      return true;
    });
  }, [voices, selectedProvider, selectedLang, selectedGender, searchQuery]);

  const selectedVoice = useMemo(
    () => voices.find((v) => v.id === selectedVoiceId) ?? null,
    [voices, selectedVoiceId]
  );

  const isEdgeVoiceSelected = (selectedVoice?.provider ?? "edge") === "edge";

  const isAudioStale = useMemo(() => {
    if (!audioUrl || !generatedSnapshot) {
      return false;
    }
    const currentProvider: Provider = selectedVoice?.provider ?? "edge";
    return (
      script.trim() !== generatedSnapshot.text ||
      selectedVoiceId !== generatedSnapshot.voiceId ||
      currentProvider !== generatedSnapshot.provider ||
      rate !== generatedSnapshot.rate ||
      pitch !== generatedSnapshot.pitch
    );
  }, [audioUrl, generatedSnapshot, script, selectedVoiceId, selectedVoice, rate, pitch]);

  const compareVoicesList = useMemo(
    () =>
      compareVoiceIds
        .map((id) => voices.find((v) => v.id === id))
        .filter((v): v is VoiceOption => Boolean(v)),
    [compareVoiceIds, voices]
  );

  const characterCount = script.length;
  const wordCount = useMemo(() => {
    const trimmed = script.trim();
    if (!trimmed) {
      return 0;
    }
    return trimmed.split(/\s+/).length;
  }, [script]);

  const estimatedDuration = useMemo(
    () => formatDurationEstimate(wordCount, rate),
    [wordCount, rate]
  );

  const speedProgress = ((rate - -30) / (40 - -30)) * 100;
  const pitchProgress = ((pitch - -15) / (15 - -15)) * 100;

  const toggleCompareVoice = (voiceId: string) => {
    setActionError(null);
    setCompareVoiceIds((prev) => {
      if (prev.includes(voiceId)) {
        return prev.filter((id) => id !== voiceId);
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), voiceId];
      }
      return [...prev, voiceId];
    });
  };

  const fetchAudioBlob = async (
    text: string,
    voice: VoiceOption
  ): Promise<{ blob: Blob; ext: "mp3" | "wav" }> => {
    const response = await fetch(`${API_BASE}/api/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        voice: voice.id,
        provider: voice.provider,
        rate: formatSignedRate(rate),
        pitch: formatSignedPitch(pitch),
      }),
    });
    if (!response.ok) {
      const msg = await extractErrorMessage(response, "Audio synthesis failed.");
      throw new Error(msg);
    }
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    const ext = contentType.includes("wav") ? "wav" : "mp3";
    return { blob: await response.blob(), ext };
  };

  const handleGenerateVoiceover = async () => {
    const trimmed = script.trim();
    if (!trimmed) {
      setActionError("Please enter a script before generating a voiceover.");
      return;
    }
    if (!selectedVoice) {
      setActionError("Please select a neural voice.");
      return;
    }

    setActionError(null);
    setStatusMessage(null);
    setIsGeneratingAudio(true);

    try {
      const { blob, ext } = await fetchAudioBlob(trimmed, selectedVoice);
      const nextUrl = URL.createObjectURL(blob);
      revokeAudioUrl();
      audioUrlRef.current = nextUrl;
      setAudioUrl(nextUrl);
      setAudioExt(ext);
      setGeneratedVoiceLabel(`${selectedVoice.label} · ${PROVIDER_LABELS[selectedVoice.provider]}`);
      setGeneratedSnapshot({
        text: trimmed,
        voiceId: selectedVoice.id,
        provider: selectedVoice.provider,
        rate,
        pitch,
      });
      setStatusMessage("Voiceover ready for preview and download.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to generate voiceover.";
      setActionError(msg);
    } finally {
      setIsGeneratingAudio(false);
    }
  };

  const handleDownloadAudio = () => {
    if (!audioUrl) {
      return;
    }
    const anchor = document.createElement("a");
    anchor.href = audioUrl;
    const slug = (selectedVoice?.name ?? "voiceover").toLowerCase().replace(/[^a-z0-9]+/g, "-");
    anchor.download = `voice-studio-${slug}.${audioExt}`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  const handleDownloadSrt = async () => {
    const trimmed = script.trim();
    if (!trimmed) {
      setActionError("Please enter a script before downloading SRT captions.");
      return;
    }
    if (!selectedVoice) {
      setActionError("Please select a neural voice.");
      return;
    }
    if (selectedVoice.provider !== "edge") {
      setActionError("SRT subtitle export is only supported for Edge neural voices.");
      return;
    }

    setActionError(null);
    setIsGeneratingSrt(true);

    try {
      const response = await fetch(`${API_BASE}/api/srt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: trimmed,
          voice: selectedVoice.id,
          provider: selectedVoice.provider,
          rate: formatSignedRate(rate),
          pitch: formatSignedPitch(pitch),
        }),
      });
      if (!response.ok) {
        const msg = await extractErrorMessage(response, "Subtitle generation failed.");
        throw new Error(msg);
      }
      const srtText = await response.text();
      const blob = new Blob([srtText], { type: "application/x-subrip;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      const slug = selectedVoice.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      anchor.download = `voice-studio-${slug}.srt`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setStatusMessage("SRT subtitle file downloaded.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to generate SRT file.";
      setActionError(msg);
    } finally {
      setIsGeneratingSrt(false);
    }
  };

  const handleCompareVoices = async () => {
    const sentence = extractFirstSentence(script);
    if (!sentence) {
      setActionError("Please enter at least one sentence in your script to compare voices.");
      return;
    }

    let targets = compareVoicesList;
    if (targets.length < 3) {
      const pool = filteredVoices.length >= 3 ? filteredVoices : voices;
      const pickedIds = new Set(targets.map((v) => v.id));
      if (selectedVoice && !pickedIds.has(selectedVoice.id)) {
        pickedIds.add(selectedVoice.id);
      }
      for (const candidate of pool) {
        if (pickedIds.size >= 4) {
          break;
        }
        pickedIds.add(candidate.id);
      }
      const mergedIds = Array.from(pickedIds).slice(0, 4);
      setCompareVoiceIds(mergedIds);
      targets = mergedIds
        .map((id) => voices.find((v) => v.id === id))
        .filter((v): v is VoiceOption => Boolean(v));
    }

    if (targets.length === 0) {
      setActionError("No voices are available to compare.");
      return;
    }

    setActionError(null);
    setCompareOpen(true);
    setCompareSentence(sentence);
    setIsComparing(true);
    revokeCompareUrls();

    setCompareResults(
      targets.map((voice) => ({
        voice,
        audioUrl: null,
        error: null,
        loading: true,
      }))
    );

    await Promise.all(
      targets.map(async (voice, index) => {
        try {
          const { blob } = await fetchAudioBlob(sentence, voice);
          const url = URL.createObjectURL(blob);
          compareUrlsRef.current.push(url);
          setCompareResults((prev) =>
            prev.map((item, idx) =>
              idx === index ? { ...item, audioUrl: url, loading: false } : item
            )
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Preview failed.";
          setCompareResults((prev) =>
            prev.map((item, idx) =>
              idx === index ? { ...item, error: msg, loading: false } : item
            )
          );
        }
      })
    );

    setIsComparing(false);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <header className="border-b border-slate-800/80 bg-slate-900">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-lg shadow-indigo-500/25">
              <AudioWaveform className="h-5 w-5 text-white" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-white">Voice Studio</h1>
              <p className="text-xs text-slate-400">
                Free keyless neural voiceovers, multi-engine voices, speed &amp; pitch tuning, and SRT captions
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs font-medium text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-3 py-1.5 rounded-full">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{voices.length > 0 ? `${voices.length} Neural Voices Ready` : "Open Neural TTS"}</span>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        {actionError && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-rose-500/40 bg-rose-950/50 px-4 py-3 text-sm text-rose-200"
          >
            <AlertCircle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="flex-1">{actionError}</div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="text-xs font-medium text-rose-300 hover:text-white px-2 py-1 rounded focus-visible:outline-2 focus-visible:outline-rose-400"
            >
              Dismiss
            </button>
          </div>
        )}

        {statusMessage && !actionError && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 rounded-xl border border-indigo-500/30 bg-indigo-950/40 px-4 py-2.5 text-sm text-indigo-200"
          >
            <Check className="h-4 w-4 text-indigo-400 shrink-0" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-7 space-y-6">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6 shadow-xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={scriptId} className="text-base font-semibold text-white flex items-center gap-2">
                  <Mic className="h-4 w-4 text-indigo-400" aria-hidden="true" />
                  <span>Voiceover Script</span>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setScript("");
                    setActionError(null);
                  }}
                  disabled={!script}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed bg-slate-800 hover:bg-slate-700 px-3 py-1.5 rounded-lg transition-colors min-h-[36px]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Clear</span>
                </button>
              </div>

              <textarea
                id={scriptId}
                aria-describedby={scriptStatsId}
                rows={9}
                value={script}
                onChange={(e) => {
                  setScript(e.target.value);
                  if (actionError) {
                    setActionError(null);
                  }
                }}
                placeholder="Paste or type your narration script here..."
                className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-4 py-3 text-base text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 resize-y leading-relaxed"
              />

              <div
                id={scriptStatsId}
                className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400 pt-1"
              >
                <div className="flex flex-wrap items-center gap-4">
                  <span>
                    <strong className="text-slate-200 font-semibold">{characterCount.toLocaleString()}</strong> characters
                  </span>
                  <span>
                    <strong className="text-slate-200 font-semibold">{wordCount.toLocaleString()}</strong> words
                  </span>
                  <span>
                    Est. duration (~150 wpm):{" "}
                    <strong className="text-indigo-300 font-semibold">{estimatedDuration}</strong>
                  </span>
                </div>
                <span className="text-slate-500">Max 20,000 chars per request</span>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6 shadow-xl space-y-5">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-white flex items-center gap-2">
                  <SlidersHorizontal className="h-4 w-4 text-indigo-400" aria-hidden="true" />
                  <span>Voice Tuning</span>
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setRate(0);
                    setPitch(0);
                  }}
                  disabled={rate === 0 && pitch === 0}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 rounded-lg transition-colors"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Reset</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <label htmlFor={speedSliderId} className="font-medium text-slate-200">
                      Speed (Rate)
                    </label>
                    <span className="font-mono text-xs font-semibold text-indigo-300 bg-indigo-500/15 px-2 py-0.5 rounded-md">
                      {formatSignedRate(rate)}
                    </span>
                  </div>
                  <input
                    id={speedSliderId}
                    type="range"
                    min={-30}
                    max={40}
                    step={5}
                    value={rate}
                    aria-valuetext={formatSignedRate(rate)}
                    onChange={(e) => setRate(Number(e.target.value))}
                    style={{ "--slider-progress": `${speedProgress}%` } as CSSProperties}
                    className="studio-slider"
                  />
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span>-30% Slower</span>
                    <span>0% Normal</span>
                    <span>+40% Faster</span>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <label htmlFor={pitchSliderId} className="font-medium text-slate-200">
                      Pitch
                    </label>
                    <span className="font-mono text-xs font-semibold text-indigo-300 bg-indigo-500/15 px-2 py-0.5 rounded-md">
                      {formatSignedPitch(pitch)}
                    </span>
                  </div>
                  <input
                    id={pitchSliderId}
                    type="range"
                    min={-15}
                    max={15}
                    step={1}
                    value={pitch}
                    aria-valuetext={formatSignedPitch(pitch)}
                    onChange={(e) => setPitch(Number(e.target.value))}
                    style={{ "--slider-progress": `${pitchProgress}%` } as CSSProperties}
                    className="studio-slider"
                  />
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span>-15Hz Deeper</span>
                    <span>0Hz Natural</span>
                    <span>+15Hz Higher</span>
                  </div>
                </div>
              </div>

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleGenerateVoiceover()}
                  disabled={isGeneratingAudio || voicesLoading}
                  className="flex-1 min-w-[200px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-600/50 disabled:cursor-not-allowed px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 transition-colors min-h-[48px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
                >
                  {isGeneratingAudio ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>Generating Voiceover...</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                      <span>Generate Voiceover</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => void handleCompareVoices()}
                  disabled={isComparing || voicesLoading || voices.length === 0}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed px-4 py-3 text-sm font-semibold text-slate-100 transition-colors min-h-[48px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
                >
                  {isComparing ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>Comparing...</span>
                    </>
                  ) : (
                    <>
                      <GitCompareArrows className="h-4 w-4 text-indigo-400" aria-hidden="true" />
                      <span>Compare Voices ({compareVoicesList.length})</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6 shadow-xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-white flex items-center gap-2">
                  <Volume2 className="h-4 w-4 text-indigo-400" aria-hidden="true" />
                  <span>Audio Output &amp; Export</span>
                </h2>
                {generatedVoiceLabel && (
                  <span className="text-xs text-slate-400 truncate max-w-full">{generatedVoiceLabel}</span>
                )}
              </div>

              {audioUrl ? (
                <div className="space-y-4">
                  {isAudioStale && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="inline-flex items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-200"
                    >
                      <AlertCircle className="h-3.5 w-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                      <span>Script or settings changed — regenerate to update audio</span>
                    </div>
                  )}
                  <audio
                    controls
                    src={audioUrl}
                    className="w-full rounded-lg"
                    aria-label="Generated voiceover preview"
                  />
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={handleDownloadAudio}
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-white transition-colors min-h-[44px]"
                    >
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>{audioExt === "wav" ? "Download WAV" : "Download MP3"}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDownloadSrt()}
                      disabled={isGeneratingSrt || !isEdgeVoiceSelected}
                      title={
                        isEdgeVoiceSelected
                          ? "Download synchronized SRT captions"
                          : "SRT captions currently support Edge voices only."
                      }
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed px-4 py-2.5 text-sm font-semibold text-slate-100 transition-colors min-h-[44px]"
                    >
                      {isGeneratingSrt ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <Captions className="h-4 w-4 text-indigo-400" aria-hidden="true" />
                      )}
                      <span>{isGeneratingSrt ? "Generating SRT..." : "Download SRT"}</span>
                    </button>

                    {!isEdgeVoiceSelected && (
                      <span className="text-xs text-slate-400">
                        SRT captions currently support Edge voices only.
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-6 text-center space-y-3">
                  <p className="text-sm text-slate-400">
                    Click <strong className="text-slate-200">Generate Voiceover</strong> to preview your neural audio here, or export captions directly.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleDownloadSrt()}
                    disabled={isGeneratingSrt || !script.trim() || !selectedVoiceId || !isEdgeVoiceSelected}
                    title={
                      isEdgeVoiceSelected
                        ? "Download synchronized SRT captions"
                        : "SRT captions currently support Edge voices only."
                    }
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed px-4 py-2 text-xs font-semibold text-slate-200 transition-colors min-h-[40px]"
                  >
                    {isGeneratingSrt ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Captions className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
                    )}
                    <span>
                      {isGeneratingSrt
                        ? "Generating SRT..."
                        : isEdgeVoiceSelected
                          ? "Download SRT"
                          : "Download SRT (Edge Only)"}
                    </span>
                  </button>
                  {!isEdgeVoiceSelected && (
                    <p className="text-xs text-slate-400">
                      SRT captions currently support Edge voices only.
                    </p>
                  )}
                </div>
              )}
            </div>
          </section>

          <aside className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-white">Neural Voice Picker</h2>
              <span className="text-xs text-slate-400">
                {filteredVoices.length} of {voices.length}
              </span>
            </div>

            {selectedVoice && (
              <div className="rounded-xl border border-indigo-500/35 bg-indigo-500/10 px-3.5 py-2.5 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-indigo-300 font-medium uppercase tracking-wider text-[10px]">
                    Active Voice
                  </span>
                  <span
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${PROVIDER_BADGE_STYLES[selectedVoice.provider]}`}
                  >
                    {PROVIDER_LABELS[selectedVoice.provider]}
                  </span>
                </div>
                <div className="text-sm font-semibold text-white">{selectedVoice.label}</div>
              </div>
            )}

            <search className="space-y-3">
              <div className="relative">
                <label htmlFor={searchInputId} className="sr-only">
                  Search voices by name or language
                </label>
                <Search
                  className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  id={searchInputId}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search voices (e.g. Ava, Multilingual, Heart, Madhur)..."
                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 pl-10 pr-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 min-h-[44px]"
                />
              </div>

              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick language filters">
                {QUICK_LANGUAGES.map((lang) => {
                  const active = selectedLang === lang.code;
                  return (
                    <button
                      key={lang.code}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedLang(lang.code)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors min-h-[32px] ${
                        active
                          ? "bg-indigo-600 text-white"
                          : "bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white"
                      }`}
                    >
                      {lang.label}
                    </button>
                  );
                })}
              </div>

              <div>
                <label htmlFor={localeSelectId} className="block text-xs font-medium text-slate-400 mb-1">
                  Locale
                </label>
                <select
                  id={localeSelectId}
                  value={selectedLang}
                  onChange={(e) => setSelectedLang(e.target.value)}
                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 min-h-[40px]"
                >
                  <option value="ALL">All Languages ({voices.length})</option>
                  <option value="MULTILINGUAL">Multilingual Voices</option>
                  {availableLocales.map((loc) => (
                    <option key={loc.code} value={loc.code}>
                      {loc.name} ({loc.code})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <span className="block text-xs font-medium text-slate-400 mb-1">Gender</span>
                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-950 p-1 border border-slate-800 min-h-[40px]">
                    {GENDERS.map((gender) => {
                      const active = selectedGender === gender;
                      return (
                        <button
                          key={gender}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSelectedGender(gender)}
                          className={`rounded-lg text-xs font-medium transition-colors py-1.5 ${
                            active
                              ? "bg-indigo-600 text-white"
                              : "text-slate-300 hover:text-white hover:bg-slate-800"
                          }`}
                        >
                          {gender}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <span className="block text-xs font-medium text-slate-400 mb-1">Engine</span>
                  <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-950 p-1 border border-slate-800 min-h-[40px]">
                    {PROVIDERS.map((provider) => {
                      const active = selectedProvider === provider.value;
                      return (
                        <button
                          key={provider.value}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSelectedProvider(provider.value)}
                          className={`rounded-lg text-xs font-medium transition-colors py-1.5 ${
                            active
                              ? "bg-indigo-600 text-white"
                              : "text-slate-300 hover:text-white hover:bg-slate-800"
                          }`}
                        >
                          {provider.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </search>

            <div className="flex items-center justify-between text-[11px] text-slate-400 border-t border-slate-800 pt-3">
              <span>Click a voice to select it</span>
              <span>Pin up to 4 for Compare</span>
            </div>

            {voicesLoading ? (
              <div className="py-12 flex flex-col items-center justify-center gap-3 text-slate-400 text-sm">
                <Loader2 className="h-6 w-6 animate-spin text-indigo-400" aria-hidden="true" />
                <span>Loading neural voices...</span>
              </div>
            ) : voicesError ? (
              <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-4 text-sm text-rose-200 space-y-3">
                <p>{voicesError}</p>
                <button
                  type="button"
                  onClick={() => void loadVoices()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              </div>
            ) : filteredVoices.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-400">
                No voices match your filters. Try clearing your search or selecting All languages/engines.
              </div>
            ) : (
              <ul className="max-h-[460px] overflow-y-auto space-y-2 pr-1" aria-label="Available neural voices">
                {filteredVoices.map((voice) => {
                  const isSelected = voice.id === selectedVoiceId;
                  const isCompared = compareVoiceIds.includes(voice.id);
                  return (
                    <li
                      key={`${voice.provider}:${voice.id}`}
                      className={`rounded-xl border p-3 transition-colors flex items-center justify-between gap-2 ${
                        isSelected
                          ? "border-indigo-500 bg-indigo-500/15"
                          : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedVoiceId(voice.id)}
                        aria-pressed={isSelected}
                        className="flex-1 text-left min-w-0 focus-visible:outline-2 focus-visible:outline-indigo-400 rounded"
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-white truncate">
                            {voice.name}
                          </span>
                          <span
                            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                              voice.gender === "Female"
                                ? "bg-fuchsia-500/15 text-fuchsia-300"
                                : voice.gender === "Male"
                                  ? "bg-sky-500/15 text-sky-300"
                                  : "bg-slate-700/60 text-slate-300"
                            }`}
                          >
                            {voice.gender}
                          </span>
                          <span
                            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${PROVIDER_BADGE_STYLES[voice.provider]}`}
                          >
                            {PROVIDER_LABELS[voice.provider]}
                          </span>
                        </div>
                        <div className="text-xs text-slate-400 truncate mt-0.5">{voice.label}</div>
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleCompareVoice(voice.id)}
                        aria-pressed={isCompared}
                        aria-label={
                          isCompared
                            ? `Remove ${voice.name} from voice comparison`
                            : `Add ${voice.name} to voice comparison`
                        }
                        className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-medium border transition-colors min-h-[32px] ${
                          isCompared
                            ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200"
                            : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-white"
                        }`}
                      >
                        {isCompared ? "Pinned" : "+ Compare"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>
        </div>

        {compareOpen && (
          <section
            aria-label="Voice comparison previews"
            className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 sm:p-6 shadow-xl space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-white flex items-center gap-2">
                  <GitCompareArrows className="h-4 w-4 text-indigo-400" aria-hidden="true" />
                  <span>Voice Comparison Preview</span>
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  First-sentence audition:{" "}
                  <span className="text-slate-200 italic">"{compareSentence}"</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCompareOpen(false)}
                className="text-xs font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 px-3 py-1.5 rounded-lg"
              >
                Close Comparison
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              {compareResults.map((item) => {
                const isActive = item.voice.id === selectedVoiceId;
                return (
                  <div
                    key={`${item.voice.provider}:${item.voice.id}`}
                    className={`rounded-xl border p-4 flex flex-col justify-between gap-3 ${
                      isActive
                        ? "border-indigo-500 bg-indigo-500/10"
                        : "border-slate-800 bg-slate-950/70"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0 flex-1">
                          <h3 className="text-sm font-semibold text-white truncate">
                            {item.voice.name}
                          </h3>
                          <span
                            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border whitespace-nowrap shrink-0 ${PROVIDER_BADGE_STYLES[item.voice.provider]}`}
                          >
                            {PROVIDER_LABELS[item.voice.provider]}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSelectedVoiceId(item.voice.id)}
                          className={`whitespace-nowrap shrink-0 text-[11px] font-semibold px-2.5 py-1 rounded-lg transition-colors ${
                            isActive
                              ? "bg-indigo-600 text-white"
                              : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                          }`}
                        >
                          {isActive ? "Selected" : "Use Voice"}
                        </button>
                      </div>
                      <p className="text-xs text-slate-400 truncate mt-1">
                        {item.voice.locale} • {item.voice.gender}
                      </p>
                    </div>

                    {item.loading ? (
                      <div className="py-4 flex items-center gap-2 text-xs text-slate-400">
                        <Loader2 className="h-4 w-4 animate-spin text-indigo-400" aria-hidden="true" />
                        <span>Synthesizing preview...</span>
                      </div>
                    ) : item.error ? (
                      <p className="text-xs text-rose-300 bg-rose-950/50 border border-rose-500/30 rounded-lg p-2.5">
                        {item.error}
                      </p>
                    ) : item.audioUrl ? (
                      <audio
                        controls
                        src={item.audioUrl}
                        className="w-full h-10"
                        aria-label={`Preview audio for ${item.voice.name}`}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
