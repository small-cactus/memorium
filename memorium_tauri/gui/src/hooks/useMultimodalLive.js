import { useState, useEffect, useRef, useCallback } from 'react';

const HOST = "generativelanguage.googleapis.com";

export const useMultimodalLive = ({ apiKey, model, tools, onToolCall, systemInstruction }) => {
    const [isConnected, setIsConnected] = useState(false);
    const [isRecording, setIsRecording] = useState(false);
    const [audioLevel, setAudioLevel] = useState(0);
    const [error, setError] = useState(null);

    const wsRef = useRef(null);
    const audioContextRef = useRef(null);
    const mediaStreamRef = useRef(null);
    const processorRef = useRef(null);
    const audioQueueRef = useRef([]);
    const isPlayingRef = useRef(false);

    // Initialize Audio Context on user interaction (start)
    const ensureAudioContext = async () => {
        if (!audioContextRef.current) {
            audioContextRef.current = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
        }
        if (audioContextRef.current.state === 'suspended') {
            await audioContextRef.current.resume();
        }
    };

    const connect = useCallback(() => {
        if (wsRef.current) return;
        setError(null);

        // Construct WebSocket URL
        const wsUrl = `wss://${HOST}/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=${apiKey}`;
        console.log("Connecting to Gemini Live:", wsUrl);

        const ws = new WebSocket(wsUrl);

        ws.onopen = () => {
            console.log("WebSocket connected");
            setIsConnected(true);
            setError(null);

            // Send Setup Message
            const setupMsg = {
                setup: {
                    model: model,
                    tools: tools,
                    generationConfig: {
                        responseModalities: ["AUDIO"],
                        speechConfig: {
                            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Schedar" } } // Example voice
                        }
                    },
                    systemInstruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined
                }
            };
            console.log("Sending setup message:", JSON.stringify(setupMsg, null, 2));
            ws.send(JSON.stringify(setupMsg));
        };

        // ... (middle parts unchanged, handled by matching context if possible, but I need to reach onclose)

        ws.onmessage = async (event) => {
            // ... existing message handler code ...
            // Since I can't easily skip 100 lines in a replace block without massive context, I will target the variable declarations and onclose separately if I can.
            // Actually, I'll just do the error state init and return first.
            // Wait, I need to modify onclose too.
            // I'll make this multiple chunks.
        };


        ws.onmessage = async (event) => {
            let data;
            try {
                if (event.data instanceof Blob) {
                    data = JSON.parse(await event.data.text());
                } else {
                    data = JSON.parse(event.data);
                }
                console.log("WS Message received:", Object.keys(data));
                if (data.serverContent) console.log("ServerContent:", Object.keys(data.serverContent));
                if (data.toolCall) console.log("ToolCall received");
            } catch (e) { console.error("Parse error", e); return; }

            // Handle server content
            if (data.serverContent) {
                // Audio
                if (data.serverContent.modelTurn?.parts?.[0]?.inlineData) {
                    const base64Audio = data.serverContent.modelTurn.parts[0].inlineData.data;
                    queueAudio(base64Audio);
                } else {
                    if (data.serverContent.modelTurn) console.log("ModelTurn received but no inlineData (audio)", data.serverContent.modelTurn);
                }

                // Interrupted?
                if (data.serverContent.interrupted) {
                    audioQueueRef.current = [];
                    isPlayingRef.current = false;
                }
            }

            // Handle Tool Calls
            if (data.toolCall) {
                const functionCalls = data.toolCall.functionCalls;
                if (functionCalls && functionCalls.length > 0) {
                    // Immediately acknowledge locally? 
                    // For now, execute sequential

                    // Helper to send response
                    const sendResponse = (responses) => {
                        ws.send(JSON.stringify({
                            toolResponse: {
                                functionResponses: responses
                            }
                        }));
                    };

                    const responses = [];
                    for (const call of functionCalls) {
                        console.log("Tool call received:", call);
                        if (onToolCall) {
                            const result = await onToolCall(call.name, call.args);
                            responses.push({
                                id: call.id,
                                name: call.name,
                                response: { result: result } // wrap in object
                            });
                        }
                    }
                    sendResponse(responses);
                }
            }
        };

        ws.onclose = (event) => {
            console.log("WebSocket disconnected", event.code, event.reason);
            if (event.code !== 1000 && event.code !== 1005) {
                setError(`Connection lost: ${event.reason || ("Code " + event.code)}`);
            }
            setIsConnected(false);
            setIsRecording(false);
            stopAudioCapture();
        };

        ws.onerror = (err) => {
            console.error("WebSocket error", err);
            setIsConnected(false);
        };

        wsRef.current = ws;
    }, [apiKey, model, tools, onToolCall, systemInstruction]);

    const disconnect = useCallback(() => {
        if (wsRef.current) {
            wsRef.current.close();
            wsRef.current = null;
        }
        stopAudioCapture();
        setIsConnected(false);
    }, []);

    // Audio Capture
    const startAudioCapture = async () => {
        await ensureAudioContext();
        const ctx = audioContextRef.current;

        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    channelCount: 1,
                    sampleRate: 16000,
                }
            });
            mediaStreamRef.current = stream;

            const source = ctx.createMediaStreamSource(stream);
            const processor = ctx.createScriptProcessor(4096, 1, 1);

            processor.onaudioprocess = (e) => {
                const inputData = e.inputBuffer.getChannelData(0);

                // Calculate volume for UI
                let sum = 0;
                for (let i = 0; i < inputData.length; i++) {
                    sum += inputData[i] * inputData[i];
                }
                const rms = Math.sqrt(sum / inputData.length);

                // Smooth the audio level (simple lerp)
                setAudioLevel(prev => prev * 0.8 + rms * 0.2);

                // Downsample/Convert to PCM 16-bit
                const pcm16 = new Int16Array(inputData.length);
                for (let i = 0; i < inputData.length; i++) {
                    let s = Math.max(-1, Math.min(1, inputData[i]));
                    pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
                }

                const base64 = btoa(String.fromCharCode(...new Uint8Array(pcm16.buffer)));

                if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                    wsRef.current.send(JSON.stringify({
                        realtimeInput: {
                            mediaChunks: [{
                                mimeType: "audio/pcm;rate=16000",
                                data: base64
                            }]
                        }
                    }));
                    // console.log("Sent audio chunk", base64.substring(0, 20) + "...");
                }
            };

            source.connect(processor);
            processor.connect(ctx.destination);
            processorRef.current = processor;

            setIsRecording(true);

        } catch (err) {
            console.error("Audio capture error", err);
        }
    };

    const stopAudioCapture = () => {
        if (mediaStreamRef.current) {
            mediaStreamRef.current.getTracks().forEach(t => t.stop());
            mediaStreamRef.current = null;
        }
        if (processorRef.current) {
            processorRef.current.disconnect();
            processorRef.current = null;
        }
        setIsRecording(false);
        setAudioLevel(0);
    };

    // Audio Playback Queue
    const queueAudio = (base64Data) => {
        const binaryString = atob(base64Data);
        const len = binaryString.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
            bytes[i] = binaryString.charCodeAt(i);
        }
        const int16 = new Int16Array(bytes.buffer);
        const float32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) {
            float32[i] = int16[i] / 32768.0;
        }

        audioQueueRef.current.push(float32);
        if (!isPlayingRef.current) {
            playNextChunk();
        }
    };

    const playNextChunk = async () => {
        if (audioQueueRef.current.length === 0) {
            isPlayingRef.current = false;
            return;
        }
        isPlayingRef.current = true;

        console.log("Playing next audio chunk, queue size:", audioQueueRef.current.length);

        await ensureAudioContext();
        const ctx = audioContextRef.current;

        const chunk = audioQueueRef.current.shift();
        const buffer = ctx.createBuffer(1, chunk.length, 24000);
        buffer.getChannelData(0).set(chunk);

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.onended = () => {
            playNextChunk();
        };
        source.start();
    };

    const toggleConnection = () => {
        if (isConnected) {
            disconnect();
        } else {
            connect();
            startAudioCapture();
        }
    };

    const sendRealtimeInput = (chunks) => {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({
                realtimeInput: {
                    mediaChunks: chunks
                }
            }));
            console.log("Sent realtime input media chunks:", chunks.length);
        }
    };

    return {
        isConnected,
        isRecording,
        audioLevel,
        connect: toggleConnection,
        disconnect,
        sendRealtimeInput,
        error
    };
};
