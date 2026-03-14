import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import MemoriumTitle from './MemoriumTitle';
import { useMultimodalLive } from './hooks/useMultimodalLive';
import ReactDOM from 'react-dom';

// Config
const DEFAULT_TOPK = 5;
const GEMINI_KEY = import.meta.env.VITE_GEMINI_API_KEY || "";
const GEMINI_MODEL = "gemini-2.5-flash";
// Keep the web client pointed at the same Space Clip API/DB. Allow override via env.
const API_BASE = import.meta.env.VITE_API_BASE || 'http://127.0.0.1:8765';
console.info("[config] API_BASE", API_BASE);

// --- Helpers ---

const TOOLS = [{
  function_declarations: [{
    name: "search_vector_db",
    description: "Search the vector database for screenshots matching a query. Always use this to find visual context for user queries.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: { type: "STRING", description: "The detailed search query for the vector database." },
        limit: { type: "INTEGER", description: "Number of results to return (default 30)." },
        start_time: { type: "STRING", description: "Optional ISO timestamp" },
        end_time: { type: "STRING", description: "Optional ISO timestamp" }
      },
      required: ["query"]
    }
  }
  ]
}
];


// Helper to resize and convert image to JPEG base64
async function fetchImageAsJpeg(url, maxDim = 1024, quality = 0.8) {
  const res = await fetch(API_BASE + url);
  if (!res.ok) throw new Error('image fetch ' + res.status);
  const blob = await res.blob();

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let width = img.width;
      let height = img.height;

      // Resize if too big
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      // Convert to JPEG base64 (stripped header for some uses, but we generally want the data only)
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      // Remove prefix "data:image/jpeg;base64,"
      const base64 = dataUrl.split(',')[1];
      resolve(base64);
    };
    img.onerror = reject;
    // Create object URL
    img.src = URL.createObjectURL(blob);
  });
}

// Perform a local vector search
async function performVectorSearch(query, limit = DEFAULT_TOPK, startTime = null, endTime = null) {
  let url = `${API_BASE}/api/search?q=${encodeURIComponent(query)}&k=${limit}`;
  if (startTime) url += `&after=${encodeURIComponent(startTime)}`;
  if (endTime) url += `&before=${encodeURIComponent(endTime)}`;

  console.info("[search] fetch", { url, query, limit, startTime, endTime });
  const res = await fetch(url);
  console.info("[search] status", res.status);
  const resClone = res.clone();

  if (!res.ok) {
    let msg = `API ${res.status}`;
    try {
      const data = await res.json();
      if (data?.error) msg += `: ${data.error}`;
    } catch (_) {
      try {
        const text = await res.text();
        msg += `: ${text.slice(0, 200)}`;
      } catch (_) {
        // ignore
      }
    }
    throw new Error(msg);
  }
  let searchData;
  try {
    searchData = await res.json();
  } catch (err) {
    try {
      const raw = await resClone.text();
      console.error("[search] raw response (non-JSON)", raw);
    } catch (_) { }
    throw new Error(`Bad JSON from API: ${err}`);
  }
  console.debug("Search response", searchData);
  const results = searchData.results || [];

  // Convert all results to JPEG for consistency and API compatibility
  for (const r of results) {
    if (!r.base64) {
      try {
        r.base64 = await fetchImageAsJpeg(r.image_url);
        r.mime = 'image/jpeg'; // Always JPEG now
      } catch (e) {
        console.error("Failed to load/convert image", r.image_url, e);
        // Fallback or leave empty? null base64 will just not show image
      }
    }
  }
  return results;
}

// Build a simple user message part with context
function buildContextParts(results) {
  const parts = [];
  results.forEach((r, idx) => {
    const preds = (r.predictions || []).map(p => (p.rank + ". " + p.label)).join("; ");
    const desc = `[ID:${r.capture_id.substring(0, 6)}]Time:${r.created_at} Preds:${preds} `;
    parts.push({ text: desc });
    if (r.base64) {
      parts.push({ inline_data: { mime_type: r.mime || "image/png", data: r.base64 } });
    }
  });
  return parts;
}

// --- Components ---

// High-Fidelity Minimal Loader
const MinimalLoader = ({ size = "medium", text }) => {
  const isSmall = size === "small";
  const dim = isSmall ? 18 : 48; // Smaller base size

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <div style={{ width: dim, height: dim, position: 'relative' }}>
        {/* Simple spinning arc */}
        <motion.span
          style={{
            display: "block",
            width: "100%",
            height: "100%",
            border: "2px solid rgba(255,255,255,0.1)",
            borderTopColor: "var(--text)",
            borderRadius: "50%"
          }}
          animate={{ rotate: 360 }}
          transition={{ duration: 0.8, repeat: Infinity, ease: "linear" }}
        />
      </div>
      {text && (
        <motion.span
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          key={text}
          style={{
            color: 'var(--text-secondary)',
            fontSize: '0.85rem',
            fontFamily: 'var(--font-ui)',
            fontWeight: 400
          }}
        >
          {text}
        </motion.span>
      )}
    </div>
  );
};

// Updated StreamMessage with redesigned Carousel
const StreamMessage = ({ role, content, image, images, isThinking, thoughtText }) => {
  const isUser = role === 'user';

  // Format timestamp helper
  const formatTime = (ts) => {
    if (!ts) return '';
    try {
      return new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch { return ''; }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: isUser ? 'flex-end' : 'flex-start',
        marginBottom: '1rem',
        padding: '0 1rem',
        width: '100%' // Ensure full width for carousel containment
      }}
    >
      {isThinking && (
        <div style={{ marginBottom: 8, marginLeft: isUser ? 0 : 4 }}>
          <MinimalLoader size="small" text={thoughtText || "Thinking..."} />
        </div>
      )}

      {(content || image || (images && images.length > 0)) && (
        <div
          className={!isUser ? "glass-panel" : ""}
          style={{
            maxWidth: isUser ? '75%' : '85%', // Slightly wider for assistant to fit carousel
            background: isUser ? 'rgba(255,255,255,0.1)' : undefined,
            padding: isUser ? '4px 14px' : '1rem 1.5rem',
            borderRadius: '18px',
            borderBottomRightRadius: isUser ? '4px' : '24px',
            borderBottomLeftRadius: !isUser ? '4px' : '24px',
            color: '#fff',
            fontSize: isUser ? '0.95rem' : '1rem',
            fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
            lineHeight: isUser ? '1.35' : '1.6',
            boxShadow: isUser ? '0 2px 10px rgba(0,0,0,0.1)' : undefined,
            border: isUser ? '1px solid rgba(255,255,255,0.08)' : undefined,
            width: isUser ? 'fit-content' : undefined
          }}
        >
          {content && <div className="markdown-content" style={{ fontSize: '0.95rem' }}><ReactMarkdown>{content}</ReactMarkdown></div>}

          {/* Main Result Image (Big Preview) */}
          {image && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              style={{ marginTop: content ? 12 : 0, borderRadius: '12px', overflow: 'hidden', border: '1px solid rgba(255,255,255,0.1)' }}
            >
              <img src={image} alt="Memory" style={{ width: '100%', display: 'block' }} />
            </motion.div>
          )}

          {/* Redesigned Carousel for 'Checked context' */}
          {images && images.length > 0 && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              style={{
                marginTop: content ? 16 : 0,
                display: 'flex',
                gap: 12,
                overflowX: 'auto',
                paddingBottom: 8,
                paddingTop: 4,
                // Hide scrollbar but keep functionality
                scrollbarWidth: 'none',
                msOverflowStyle: 'none'
              }}
              className="no-scrollbar" // Assuming global css has this or we rely on inline styles below
            >
              <style>{`.no-scrollbar::-webkit-scrollbar { display: none; }`}</style>
              {images.map((item, idx) => {
                // Handle both old (string) and new (object) formats for backward compat during dev
                const src = typeof item === 'string' ? item : item.url;
                const timestamp = typeof item === 'object' ? item.created_at : null;
                const timeStr = timestamp ? formatTime(timestamp) : '';

                return (
                  <motion.div
                    key={idx}
                    style={{
                      flex: '0 0 auto',
                      width: 160,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6
                    }}
                    whileHover={{ scale: 1.02, opacity: 1 }}
                    initial={{ opacity: 0.8 }}
                  >
                    <div style={{
                      height: 90,
                      width: '100%',
                      borderRadius: 10,
                      overflow: 'hidden',
                      border: '1px solid rgba(255,255,255,0.15)',
                      background: 'rgba(0,0,0,0.2)',
                      position: 'relative'
                    }}>
                      <img
                        src={src}
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      />
                    </div>

                    {/* Minimal Metadata */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 2px' }}>
                      <span style={{
                        fontSize: '0.7rem',
                        color: 'rgba(255,255,255,0.6)',
                        fontFamily: 'var(--font-mono)', // Use mono for numbers
                        letterSpacing: '0.5px'
                      }}>
                        {timeStr || 'MEMORY'}
                      </span>
                      <div style={{ width: 4, height: 4, borderRadius: '50%', background: 'rgba(255,255,255,0.3)' }} />
                    </div>
                  </motion.div>
                );
              })}
            </motion.div>
          )}
        </div>
      )}
    </motion.div>
  );
};

import DebugDashboard from './DebugDashboard';
import Onboarding from './Onboarding';
import StartupLoading from './StartupLoading';
import clickAudio from './assets/click.mp3';

const App = () => {
  // --- Click Sound Logic ---
  const clickBufferRef = useRef(null);
  const audioCtxRef = useRef(null);

  useEffect(() => {
    // Pre-load and decode audio buffer
    const loadSound = async () => {
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        audioCtxRef.current = ctx;
        const res = await fetch(clickAudio);
        const arrayBuffer = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arrayBuffer);
        clickBufferRef.current = decoded;
      } catch (e) {
        console.warn("Failed to load click sound:", e);
      }
    };
    loadSound();
  }, []);

  const playClickSound = useCallback(() => {
    if (!clickBufferRef.current || !audioCtxRef.current) return;
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') ctx.resume();

    const source = ctx.createBufferSource();
    source.buffer = clickBufferRef.current;

    const gainNode = ctx.createGain();
    gainNode.gain.value = 0.4;

    source.connect(gainNode);
    gainNode.connect(ctx.destination);

    // Play only the first 0.3s
    source.start(0, 0, 0.3);
  }, []);

  useEffect(() => {
    const handleGlobalClick = (e) => {
      // Find the nearest button or element with role="button"
      const target = e.target.closest('button, [role="button"]');
      if (target) {
        playClickSound();
      }
    };
    document.addEventListener('mousedown', handleGlobalClick);
    return () => document.removeEventListener('mousedown', handleGlobalClick);
  }, [playClickSound]);

  const [messages, setMessages] = useState([
    { id: 'welcome', role: 'system', content: "I'm Memorium. What do you remember?" }
  ]);

  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [thoughtText, setThoughtText] = useState('');
  const bottomRef = useRef(null);

  // App Lifecycle State
  const [onboardingState, setOnboardingState] = useState(null); // null = checking
  const [isBackendReady, setIsBackendReady] = useState(false);
  const onboardingVisible = onboardingState && !onboardingState.is_complete;
  const hiddenWhenOnboarding = onboardingVisible ? { opacity: 0, pointerEvents: 'none', visibility: 'hidden' } : {};
  const backendWarnTimer = useRef(null);
  const backendBootingRef = useRef(false);

  // Check Onboarding on Mount
  useEffect(() => {
    const checkOnboarding = async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const state = await invoke('get_onboarding_state');
        console.log("[Onboarding] State loaded:", state);
        setOnboardingState(state);
      } catch (e) {
        console.error('Failed to load onboarding state', e);
        // Do NOT assume complete on error. Force restart of onboarding to be safe.
        setOnboardingState({
          has_seen_welcome: false,
          has_granted_permissions: false,
          is_complete: false,
          last_step: 'welcome',
          build_number: "0.0.0"
        });
      }
    };
    checkOnboarding();
  }, []);

  // Debug State
  const [isDebugOpen, setIsDebugOpen] = useState(false);
  const [bootstrapLogs, setBootstrapLogs] = useState([]);

  // Health Check Poll
  // Backend Events Listener
  useEffect(() => {
    const unlisten = (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');

        const u1 = await listen('backend-stdout', (event) => {
          const msg = event.payload;
          if (msg.includes("[BOOTSTRAP")) {
            // Clean message
            // const clean = msg.replace(/\[BOOTSTRAP_\w+\]\s*/, "");
            setBootstrapLogs(prev => {
              const next = [...prev, msg];
              return next.length > 500 ? next.slice(-500) : next;
            });
            // Let's use a toast notification
            // Assuming we have a toast system? No, let's just use console for now + a simple overlay state?
            // Or just update the debug dashboard logs?
          }
        });

        const u2 = await listen('backend-stderr', (event) => {
          const msg = event.payload;
          if (msg.includes("Error") || msg.includes("Traceback") || msg.includes("[BACKEND_EXIT]")) {
            setBootstrapLogs(prev => {
              const next = [...prev, `[ERR] ${msg}`];
              return next.length > 500 ? next.slice(-500) : next;
            });
            setIsDebugOpen(true);
          }
        });

        const u3 = await listen('backend-terminated', (event) => {
          const msg = event.payload;
          setBootstrapLogs(prev => {
            const next = [...prev, `[EXIT] ${msg}`];
            return next.length > 500 ? next.slice(-500) : next;
          });
          setIsDebugOpen(true);
        });

        return () => {
          u1();
          u2();
          u3();
        };
      } catch (e) {
        console.error("Failed to listen to backend events", e);
      }
    })();

    return () => {
      // unlisten promise cleanup
    };
  }, []);

  // periodic health check
  useEffect(() => {
    let cancelled = false;
    const checkHealth = async () => {
      try {
        const res = await fetch(`${API_BASE}/status`);
        if (!cancelled && res.ok) {
          const json = await res.json();
          const hasQueue = json.queue_size !== undefined && json.queue_size !== null;
          setIsBackendReady(hasQueue);
        } else if (!cancelled) {
          setIsBackendReady(false);
        }
      } catch {
        if (!cancelled) setIsBackendReady(false);
      }
    };
    checkHealth();
    const interval = setInterval(checkHealth, 5000);
    return () => { cancelled = true; clearInterval(interval); };
  }, []);

  // Toggle Debug with Shortcut Cmd+Shift+D
  useEffect(() => {
    const handleKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setIsDebugOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  // Keep track of all images found in this session for ID lookup
  const sessionImages = useRef(new Map());

  // Abort Controller for stopping generation
  const abortRef = useRef(null);

  const hasStarted = messages.length > 1;

  // --- Voice Mode Integration ---

  const [toolStatus, setToolStatus] = useState(null);

  // Memoize the tool handler to prevent hook re-initialization
  const handleLiveToolCall = useCallback(async (name, args) => {
    console.log("Live Tool Call:", name, args);
    if (name === "search_vector_db") {
      setToolStatus(`Searching for "${args.query}"...`);
      try {
        const results = await performVectorSearch(args.query, args.limit, args.start_time, args.end_time);
        // Result logging
        console.log(`[LiveTool] Found ${results.length} results.`);

        setToolStatus("Analyzing results...");

        // Short delay to let user read the status before clearing (optional, but nice)
        setTimeout(() => setToolStatus(null), 1500);

        // Strip base64 to avoid exploding the WebSocket payload size (600KB+ causes disconnects)
        const lightweightResults = results.map(r => ({
          capture_id: r.capture_id,
          created_at: r.created_at,
          predictions: r.predictions,
          // Provide URL as path if path is missing, so model has a reference
          image_path: r.image_path || r.image_url,
          image_url: r.image_url,
          mime: r.mime
        }));

        // Send the first image as a separate RealtimeInput media chunk so the model "sees" it efficiently
        if (results.length > 0 && sendRealtimeInputRef.current) {
          const firstWithImage = results.find(r => r.base64);
          if (firstWithImage) {
            console.log(`[LiveTool] Sending first image as RealtimeInput. Mime: ${firstWithImage.mime}, Base64Len: ${firstWithImage.base64?.length}`);
            if (firstWithImage.base64 && firstWithImage.base64.startsWith("data:")) {
              console.warn("[LiveTool] Base64 likely contains header, stripping forbidden by API");
            }

            sendRealtimeInputRef.current([{
              mimeType: firstWithImage.mime,
              data: firstWithImage.base64
            }]);
          } else {
            console.warn("[LiveTool] No image payloads available to send as RealtimeInput (all /api/frame fetches failed).");
          }
        }

        console.log(`[LiveTool] Sending lightweight payload: ${(JSON.stringify(lightweightResults).length / 1024).toFixed(2)} KB`);

        return lightweightResults;
      } catch (e) {
        console.error("Live tool error", e);
        setToolStatus("Error searching");
        setTimeout(() => setToolStatus(null), 2000);
        return { error: e.message };
      }
    }
    return { error: "Unknown tool" };
  }, []);

  // Memoize tools config
  const LIVE_TOOLS = React.useMemo(() => [{
    functionDeclarations: TOOLS[0].function_declarations
  }], []);

  const systemInstructionText = React.useMemo(() => [
    "You are Memorium, the user's external visual memory. You are a proactive extension of their mind.",
    "Your goal is to make the user feel like you have perfect recall of everything they've done.",
    "",
    "**CORE BEHAVIOR: ANTICIPATE & ACT**",
    "1. **Proactive Search**: If the user mentions a topic, IMMEDIATELY use `search_vector_db`.",
    "2. **Search First**: Do not ask permission. Just search.",
    "3. **Response Style**: Speak naturally. Describe what you found in the tool results as if recalling a memory.",
    "- Be fast. Be helpful. Feel like magic."
  ].join("\n"), []);

  // Ref to access sendRealtimeInput inside the tool callback (which is passed to the hook)
  const sendRealtimeInputRef = useRef(null);

  const { isConnected, audioLevel, connect, disconnect, sendRealtimeInput, error } = useMultimodalLive({
    apiKey: GEMINI_KEY,
    model: "models/gemini-2.5-flash-native-audio-preview-12-2025",
    tools: LIVE_TOOLS,
    onToolCall: handleLiveToolCall,
    systemInstruction: systemInstructionText
  });

  // Keep ref updated
  useEffect(() => {
    sendRealtimeInputRef.current = sendRealtimeInput;
  }, [sendRealtimeInput]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, thoughtText]);

  // Start backend once
  useEffect(() => {
    if (!onboardingState) return;
    if (!(onboardingState.has_granted_permissions || onboardingState.is_complete)) return;
    if (backendBootingRef.current) return;
    backendBootingRef.current = true;
    (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('start_backend');
        await invoke('start_capture_loop', { apiBase: API_BASE });
      } catch (e) {
        console.error('start_backend failed', e);
        backendBootingRef.current = false; // allow retry if it fails
      }
    })();
  }, [onboardingState]);

  // Auto-open debug if backend takes too long after onboarding is complete
  useEffect(() => {
    if (onboardingState?.is_complete && !isBackendReady) {
      if (backendWarnTimer.current) clearTimeout(backendWarnTimer.current);
      backendWarnTimer.current = setTimeout(() => {
        setIsDebugOpen(true);
      }, 15000); // 15s grace period
      return () => {
        if (backendWarnTimer.current) clearTimeout(backendWarnTimer.current);
      };
    }
    return undefined;
  }, [onboardingState, isBackendReady]);

  const streamGemini = async (payload, signal) => {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:streamGenerateContent?alt=sse&key=${GEMINI_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal // Pass abort signal
    });

    if (!response.ok) throw new Error("Stream failed: " + response.status);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalContent = "";
    let functionCall = null;
    let finishReason = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (line.startsWith('data: ')) {
          const jsonStr = line.slice(6).trim();
          if (jsonStr === '[DONE]') continue;
          try {
            const data = JSON.parse(jsonStr);
            const candidate = data.candidates?.[0];
            if (candidate?.finishReason) {
              finishReason = candidate.finishReason;
            }
            const parts = candidate?.content?.parts || [];
            for (const part of parts) {
              if (part.text) finalContent += part.text;
              if (part.functionCall) functionCall = part.functionCall;
            }
          } catch (e) {
            // ignore parse errors or partial jsons
          }
        }
      }
    }
    return { text: finalContent, functionCall, finishReason };
  };

  const handleStop = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      setIsLoading(false);
      setMessages(prev => [...prev, {
        id: Date.now().toString(),
        role: 'system',
        content: "Stopped."
      }]);
    }
  };

  const handleReset = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setIsLoading(false);
    setThoughtText('');
    setInput('');
    setMessages([{ id: 'welcome', role: 'system', content: "I'm Memorium. What do you remember?" }]);
    sessionImages.current.clear();
  };

  const handleSearch = async () => {
    if (!input.trim() || isLoading) return;
    const q = input.trim();
    setInput('');
    setIsLoading(true);
    setThoughtText("Thinking...");

    // Init AbortController
    abortRef.current = new AbortController();

    const userMsgId = Date.now().toString();
    setMessages(prev => [...prev, { id: userMsgId, role: 'user', content: q }]);

    let idxCounter = 0;
    const getNextId = () => Date.now().toString() + "-" + (idxCounter++);

    let chatHistory = [];
    let iterations = 0;
    const MAX_ITERATIONS = 5;
    let answered = false;

    try {
      setThoughtText(`Analyzing...`);

      // Removed auto-initial search. Rely on model tool use.

      // Setup Linear Conversation History
      const systemInstruction = [
        "You are Memorium, an intelligent visual memory assistant.",
        "Your Goal: Accurately find and describe the user's past activities based on screenshots.",
        "",
        "STRICT RESPONSE FORMAT:",
        "1.  **Format**: Use Markdown. Use bold for emphasis, lists for multiple items, and code blocks if relevant.",
        "2.  **No Raw IDs**: NEVER output 'ID:xxxxx' as your answer. Using the ID is for internal referencing only.",
        "3.  **The <answer> Tag**: When you have found the matching memory/screenshot, you MUST wrap your final response in this specific XML tag:",
        "    <answer id=\"CAPTURE_ID\">",
        "      Your detailed, natural language description of the memory goes here. Use Markdown.",
        "    </answer>",
        "",
        "    - The `id` attribute MUST match the capture ID from the context (e.g., 'a1b2c3').",
        "    - The content inside must be a friendly, helpful description.",
        "",
        "Visual Matching Rules:",
        "- The vector DB matches *visual features* (colors, shapes, layouts).",
        "- When searching, translate keywords into visual descriptions (e.g. 'coding' -> 'dark screen with colored text').",
        "- IGNORE screenshots of the 'Memorium' interface itself (e.g., screens showing this chat, the 'Memorium' title, or the search bar), unless the user specifically asks about their interactions with Memorium.",
        "- ALWAYS use the `search_vector_db` tool to find relevant screenshots.",
        "- Start with a broad visually descriptive query.",
        "- Reply directly with the <answer> block when you found the matching screenshot.",
        "Context provided below."
      ].join("\n");


      const initialParts = [{ text: systemInstruction + "\n\nUser: " + q + "\n\nInitial Context:\n(None, use tools to search)" }];

      chatHistory.push({ role: "user", parts: initialParts });

      while (iterations < MAX_ITERATIONS && !answered) {
        if (abortRef.current?.signal.aborted) throw new Error("Aborted");
        iterations++;

        const payload = {
          contents: chatHistory,
          tools: TOOLS,
          generationConfig: { temperature: 0.3, maxOutputTokens: 1000 },
          safetySettings: [
            { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
            { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
            { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
            { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" }
          ]
        };

        setThoughtText(iterations > 1 ? "Checking..." : "Reading...");

        const { text, functionCall, finishReason } = await streamGemini(payload, abortRef.current.signal);

        if (functionCall) {
          chatHistory.push({ role: "model", parts: [{ functionCall }] });
          const { name, args } = functionCall;

          if (name === "search_vector_db") {
            setThoughtText(`Checking: "${args.query}"...`); // Visual Feedback
            const newRes = await performVectorSearch(args.query, args.limit || 5, args.start_time, args.end_time);

            // Register new results
            newRes.forEach(r => {
              const shortId = r.capture_id.substring(0, 6);
              sessionImages.current.set(shortId, API_BASE + r.image_url);
            });

            // Add visible thumbnail feedback to User UI
            if (newRes.length > 0) {
              setMessages(prev => [...prev, {
                id: getNextId(),
                role: 'system',
                content: `Scanned ${newRes.length} memories for "${args.query}"`,
                images: newRes.map(r => ({
                  url: API_BASE + r.image_url,
                  created_at: r.created_at,
                  capture_id: r.capture_id
                }))
              }]);
            }

            chatHistory.push({
              role: "function",
              parts: [{ functionResponse: { name, response: { found: newRes.length } } }]
            });

            const newContextParts = [{ text: "Here are the new results found:\n" }];
            newContextParts.push(...buildContextParts(newRes));
            chatHistory.push({ role: "user", parts: newContextParts });

            // Wait for next loop to get text answer or more searches

          }
        } else {
          // Check for <answer> tag
          const answerMatch = text.match(/<answer id="([^"]+)">([\s\S]*?)<\/answer>/);

          if (answerMatch) {
            const foundId = answerMatch[1];
            const content = answerMatch[2].trim();
            const foundImage = sessionImages.current.get(foundId);

            answered = true;
            setIsLoading(false);
            setMessages(prev => [...prev, {
              id: getNextId(),
              role: 'assistant',
              content: content,
              image: foundImage // This triggers the big thumbnail
            }]);
            return;
          }

          // Fallback if no tag found but loop finished or explicit stop
          if (text && !functionCall) {
            answered = true;
            setIsLoading(false);
            setMessages(prev => [...prev, {
              id: getNextId(),
              role: 'assistant',
              content: text
            }]);
            return;
          }
        }
      }

      if (!answered) {
        setIsLoading(false);
        setMessages(prev => [...prev, {
          id: getNextId(),
          role: 'assistant',
          content: "I searched but couldn't find a match."
        }]);
      }

    } catch (e) {
      if (e.message === "Aborted" || e.name === "AbortError") return;
      console.error("[ui] search failed", e);
      setIsLoading(false);
      setMessages(prev => [...prev, { id: getNextId(), role: 'system', content: `Error: ${e.message}` }]);
    }
  };


  return (
    <motion.div style={{
      display: 'flex', flexDirection: 'column', height: '100%',
      justifyContent: hasStarted ? 'flex-start' : 'center',
      alignItems: 'center',
      position: 'relative', overflow: 'hidden',
      color: 'var(--text)',
      width: '100%'
    }}>
      {/* Onboarding Overlay */}
      <AnimatePresence>
        {onboardingState && !onboardingState.is_complete && (
          <Onboarding
            initialState={onboardingState}
            backendReady={isBackendReady}
            onComplete={() => setOnboardingState(prev => ({ ...prev, is_complete: true }))}
            onStateChange={(next) => setOnboardingState(prev => ({ ...prev, ...next }))}
          />
        )}
      </AnimatePresence>

      {/* Startup Loading Screen (Backend) */}
      <AnimatePresence>
        {onboardingState && onboardingState.is_complete && !isBackendReady && (
          <StartupLoading
            apiBase={API_BASE}
            onReady={() => setIsBackendReady(true)}
            onOpenDebug={() => setIsDebugOpen(true)}
          />
        )}
      </AnimatePresence>

      {/* Drag Region - Transparent and Interactive for Window Movement */}
      <div data-tauri-drag-region style={{
        position: 'fixed',
        top: 0, left: 0, right: 0,
        height: '40px',
        zIndex: 9998, // Below Debug Dot (99999) but above content
        background: 'transparent'
      }} />

      {/* Debug Dashboard */}
      <DebugDashboard
        isOpen={isDebugOpen}
        onClose={() => setIsDebugOpen(false)}
        apiBase={API_BASE}
        bootstrapLogs={bootstrapLogs}
        onRestartBackend={async () => {
          try {
            setIsBackendReady(false);
            const { invoke } = await import('@tauri-apps/api/core');
            await invoke('restart_backend');
            setBootstrapLogs(prev => [...prev, '[BOOTSTRAP_STATUS] Restart requested...']);
            // Immediately trigger a health poll to surface failures fast
            const res = await fetch(`${API_BASE}/health`);
            setIsBackendReady(res.ok);
          } catch (e) {
            console.error('Restart backend failed', e);
            setBootstrapLogs(prev => [...prev, `[ERR] Restart failed: ${e.message || e}`]);
            setIsBackendReady(false);
          }
        }}
        onResetPermissions={async () => {
          try {
            const { invoke } = await import('@tauri-apps/api/core');
            console.log("[Permissions] App.jsx triggering reset_permissions command...");
            await invoke('reset_permissions');
            setBootstrapLogs(prev => [...prev, '[BOOTSTRAP_STATUS] macOS privacy entries reset. Please re-toggle Memorium in Screen Recording/Input Monitoring.']);
            // Prompt screen recording again to register correct app entry
            console.log("[Permissions] App.jsx triggering request_permission(screen)...");
            await invoke('request_permission', { permission: 'screen' });
          } catch (e) {
            console.error('Reset permissions failed', e);
            setBootstrapLogs(prev => [...prev, `[ERR] Permission reset failed: ${e.message || e}`]);
          }
        }}
      />

      {/* Backend Status Dot (Top Right) */}
      {ReactDOM.createPortal(
        <motion.div
          onClick={() => setIsDebugOpen(true)}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          style={{
            position: 'fixed',
            top: 14, right: 14,
            width: 10, height: 10, borderRadius: '50%',
            background: isBackendReady ? '#10b981' : '#f59e0b',
            cursor: 'pointer', zIndex: 120000,
            boxShadow: '0 0 10px rgba(0,0,0,0.5)'
          }}
          whileHover={{ scale: 1.5 }}
        />,
        document.body
      )}

      {/* Voice Mode Overlay - PORTALED to Body */}
      {
        ReactDOM.createPortal(
          <AnimatePresence>
            {(isConnected || error) && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                style={{
                  position: 'fixed', inset: 0, zIndex: 9999,
                  background: 'rgba(0,0,0,0.9)', backdropFilter: 'blur(30px)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  flexDirection: 'column'
                }}
              >
                {error ? (
                  <div style={{ color: '#ef4444', textAlign: 'center', maxWidth: '80%' }}>
                    <h2 style={{ fontSize: '1.5rem', marginBottom: 10 }}>Connection Error</h2>
                    <p style={{ opacity: 0.8 }}>{error}</p>
                    <motion.button
                      whileHover={{ scale: 1.1 }}
                      whileTap={{ scale: 0.95 }}
                      onClick={disconnect} // This will clear state or we need a cleaner
                      style={{
                        marginTop: 30, background: 'rgba(255,255,255,0.1)', border: 'none',
                        color: '#fff', padding: '10px 24px', borderRadius: '20px', cursor: 'pointer'
                      }}
                    >
                      Close
                    </motion.button>
                  </div>
                ) : (
                  <>
                    <div style={{ position: 'relative', width: 200, height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      {/* Outer Glow */}
                      <motion.div
                        style={{
                          position: 'absolute', inset: 0,
                          borderRadius: '50%',
                          background: 'radial-gradient(circle, rgba(167,139,250,0.8) 0%, rgba(244,114,182,0) 70%)',
                          opacity: 0.6,
                        }}
                        animate={{
                          scale: 1 + Math.min(audioLevel * 2, 0.6),
                          opacity: 0.4 + Math.min(audioLevel, 0.4)
                        }}
                        transition={{ duration: 0.05, ease: "linear" }}
                      />

                      {/* Core */}
                      <div style={{
                        width: 80, height: 80, background: '#fff', borderRadius: '50%',
                        boxShadow: '0 0 50px rgba(255,255,255,0.3)',
                        zIndex: 10,
                        display: 'flex', alignItems: 'center', justifyContent: 'center'
                      }}>
                        <motion.div
                          animate={{ scale: [1, 1.1, 1] }}
                          transition={{ repeat: Infinity, duration: 2, ease: "easeInOut" }}
                          style={{ width: 10, height: 10, background: '#000', borderRadius: '50%' }}
                        />
                      </div>
                    </div>

                    {/* Text Status */}
                    <div style={{ height: 60, marginTop: 40, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                      {toolStatus ? (
                        <motion.div
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -10 }}
                          key="tool"
                          style={{
                            background: 'rgba(255,255,255,0.1)', padding: '8px 16px', borderRadius: '20px',
                            display: 'flex', alignItems: 'center', gap: 8, border: '1px solid rgba(255,255,255,0.1)'
                          }}
                        >
                          <MinimalLoader size="small" />
                          <span style={{ fontSize: '0.9rem', color: '#fff' }}>{toolStatus}</span>
                        </motion.div>
                      ) : (
                        <motion.h2
                          initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                          style={{ fontWeight: 200, color: '#fff', fontSize: '1.5rem', letterSpacing: '2px', margin: 0 }}
                        >
                          LISTENING
                        </motion.h2>
                      )}
                    </div>

                    <motion.button
                      whileHover={{ scale: 1.1 }}
                      whileTap={{ scale: 0.95 }}
                      onClick={disconnect}
                      style={{
                        marginTop: 40,
                        background: 'transparent',
                        border: '1px solid rgba(255,255,255,0.2)',
                        color: 'rgba(255,255,255,0.6)',
                        padding: '12px 32px',
                        borderRadius: '30px',
                        fontSize: '0.9rem',
                        cursor: 'pointer',
                        textTransform: 'uppercase',
                        letterSpacing: '1px',
                        transition: 'all 0.2s'
                      }}
                    >
                      Close
                    </motion.button>
                  </>
                )}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )
      }

      <div style={hiddenWhenOnboarding}>
        {/* Header */}
        <AnimatePresence>
          {hasStarted && (
            <motion.div
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              style={{
                padding: '20px 1rem',
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                position: 'relative',
                zIndex: 10
              }}
            >
              <div className="glass-panel" style={{
                borderRadius: '50px',
                padding: '8px 24px',
                display: 'inline-block',
                boxShadow: '0 4px 30px rgba(0, 0, 0, 0.1)',
                background: 'rgba(20, 20, 20, 0.4)'
              }}>
                <h1 style={{
                  margin: 0,
                  fontSize: '1.2rem',
                  fontWeight: 200,
                  letterSpacing: '-1px',
                  background: 'linear-gradient(to right, #fff, #a78bfa)',
                  WebkitBackgroundClip: 'text',
                  WebkitTextFillColor: 'transparent',
                }}>
                  Memorium
                </h1>
              </div>

              <motion.button
                whileHover={{ scale: 1.1, backgroundColor: 'rgba(255,255,255,0.15)' }}
                whileTap={{ scale: 0.95 }}
                onClick={handleReset}
                style={{
                  position: 'absolute',
                  right: '1rem',
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  color: 'var(--text-secondary)',
                  borderRadius: '50%',
                  width: '36px',
                  height: '36px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  outline: 'none'
                }}
                title="New Chat"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="5" x2="12" y2="19"></line>
                  <line x1="5" y1="12" x2="19" y2="12"></line>
                </svg>
              </motion.button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Messages */}
        {
          hasStarted && (
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: '2rem', width: '100%', maxWidth: 900, margin: '0 auto' }}>
              <div style={{ height: '1rem', flexShrink: 0 }} />
              <AnimatePresence>
                {messages.filter(m => m.id !== 'welcome').map(m => (
                  <StreamMessage key={m.id} {...m} />
                ))}
                {isLoading && (
                  <StreamMessage key="thinking" role="model" isThinking={true} thoughtText={thoughtText} />
                )}
              </AnimatePresence>
              <div ref={bottomRef} />
            </div>
          )
        }

        {/* Input */}
        <motion.div
          layout
          transition={{ type: "spring", stiffness: 400, damping: 30 }}
          style={{
            width: '100%', maxWidth: '900px', alignSelf: 'center',
            marginBottom: hasStarted ? '2rem' : '0', padding: '0 1rem', zIndex: 10
          }}
        >
          <AnimatePresence>
            {!hasStarted && (
              <motion.div
                initial={{ scale: 0.8 }}
                animate={{ scale: 1 }}
                exit={{ opacity: 0, height: 0 }}
                transition={{
                  scale: { duration: 1.5, ease: "easeOut" }
                }}
                style={{ textAlign: 'center', marginBottom: '3rem' }}
              >
                <MemoriumTitle hasStarted={hasStarted} />
                {/* HDR Glow Effect Removed */}
              </motion.div>
            )}
          </AnimatePresence>

          <div className="glass-panel" style={{
            borderRadius: '24px', padding: '10px', display: 'flex', gap: '12px',
            boxShadow: '0 8px 32px rgba(0,0,0,0.2)', border: '1px solid rgba(255,255,255,0.05)'
          }}>
            {/* Voice Button */}
            <motion.button
              whileHover={{ scale: 1.1, backgroundColor: 'rgba(255,255,255,0.15)' }}
              whileTap={{ scale: 0.95 }}
              onClick={connect}
              style={{
                width: 44, height: 44,
                borderRadius: '50%',
                border: 'none',
                background: 'rgba(255,255,255,0.05)',
                color: '#fff',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: 'pointer',
                alignSelf: 'center',
                marginLeft: 4
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
                <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
                <line x1="12" y1="19" x2="12" y2="23"></line>
                <line x1="8" y1="23" x2="16" y2="23"></line>
              </svg>
            </motion.button>

            <input
              type="text" value={input} onChange={e => setInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleSearch()}
              placeholder="Search your memory..."
              disabled={isLoading} autoFocus
              style={{
                flex: 1, background: 'transparent', border: 'none', color: '#fff',
                fontSize: '18px', padding: '14px 10px', outline: 'none'
              }}
            />
            <motion.button
              whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }}
              onClick={isLoading ? handleStop : handleSearch}
              style={{
                background: 'var(--text)', color: '#000', border: 'none', borderRadius: '18px',
                width: '52px', height: '52px', display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: 'pointer'
              }}
            >
              {isLoading ? (
                // Stop Icon (Square)
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
              ) : (
                // Thick Arrow Up
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="19" x2="12" y2="5"></line>
                  <polyline points="5 12 12 5 19 12"></polyline>
                </svg>
              )}
            </motion.button>
          </div>
        </motion.div >
      </div>

    </motion.div >
  );
};

export default App;
