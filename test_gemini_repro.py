import requests
import json
import os

GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_MODEL = "gemini-2.5-flash"
URL = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:streamGenerateContent?alt=sse&key={GEMINI_KEY}"

# Tools definition matching App.jsx
TOOLS = [{
    "function_declarations": [{
        "name": "search_vector_db",
        "description": "Search the vector database for screenshots matching a query. Supports filtering by time range. Use this if the initial context is insufficient.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "query": {"type": "STRING", "description": "The detailed search query for the vector database."},
                "limit": {"type": "INTEGER", "description": "Number of results to return (default 30)."},
                "start_time": {"type": "STRING", "description": "Optional ISO timestamp"},
                "end_time": {"type": "STRING", "description": "Optional ISO timestamp"}
            },
            "required": ["query"]
        }
    }, {
        "name": "provide_answer",
        "description": "Provide the final answer to the user.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "chosen_index": {"type": "INTEGER", "description": "The 0-based index of the best screenshot in the Context list."},
                "answer": {"type": "STRING", "description": "The concise answer."},
                "reason": {"type": "STRING", "description": "Why this image was chosen."}
            },
            "required": ["chosen_index", "answer", "reason"]
        }
    }]
}]

# Mock Chat History
chat_history = [
    {
        "role": "user",
        "parts": [{
            "text": "You are Memorium, a visual match agent.\nGoal: find the best screenshot for the user's request from the provided context.\nVisual Matching Rules:\n- The vector DB matches *visual features* (colors, shapes, layouts).\n- When searching, translate keywords into visual descriptions (e.g. 'coding' -> 'dark screen with colored text').\n- If the Initial Context is empty or irrelevant, you MUST use `search_vector_db`.\n- Start with a broad visual search query if unsure.\n- Use `provide_answer` ONLY when you see the matching screenshot.\nContext provided below.\n\nUser: what did I do yesterday\n\nInitial Context:\n"
        }]
    }
]

payload = {
    "contents": chat_history,
    "tools": TOOLS,
    "generationConfig": {"temperature": 0.3, "maxOutputTokens": 500},
    "safetySettings": [
        {"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_NONE"},
        {"category": "HARM_CATEGORY_HATE_SPEECH", "threshold": "BLOCK_NONE"},
        {"category": "HARM_CATEGORY_SEXUALLY_EXPLICIT", "threshold": "BLOCK_NONE"},
        {"category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "BLOCK_NONE"}
    ]
}

print(f"Sending request to {URL}...")
try:
    if not GEMINI_KEY:
        raise RuntimeError("Set GEMINI_API_KEY before running this debug script.")
    with requests.post(URL, json=payload, headers={'Content-Type': 'application/json'}, stream=True) as response:
        response.raise_for_status()
        print("Response status:", response.status_code)
        
        for line in response.iter_lines():
            if line:
                decoded_line = line.decode('utf-8')
                if decoded_line.startswith('data: '):
                    json_str = decoded_line[6:].strip()
                    if json_str == '[DONE]':
                        print("[DONE]")
                        break
                    try:
                        data = json.loads(json_str)
                        print(json.dumps(data, indent=2))
                    except json.JSONDecodeError as e:
                        print(f"JSON Parse Error: {e} | Line: {decoded_line}")
                else:
                    print(f"Ignored line: {decoded_line}")

except Exception as e:
    print(f"Error: {e}")
