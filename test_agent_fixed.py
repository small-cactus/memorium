import urllib.request
import urllib.parse
import json
import ssl
import time
import os

GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_MODEL = "gemini-2.5-flash"
API_BASE = "http://localhost:8765"

# --- Tools Definition ---
TOOLS_DEF = [{
  "function_declarations": [{
    "name": "search_vector_db",
    "description": "Search the vector database for screenshots matching a query. Supports filtering by time range.",
    "parameters": {
      "type": "OBJECT",
      "properties": {
        "query": { "type": "STRING", "description": "The visual search query." },
        "limit": { "type": "INTEGER", "description": "Number of results (default 10)." },
        "start_time": { "type": "STRING" },
        "end_time": { "type": "STRING" }
      },
      "required": ["query"]
    }
  }, {
    "name": "provide_answer",
    "description": "Provide the final answer to the user.",
    "parameters": {
      "type": "OBJECT",
      "properties": {
        "chosen_index": { "type": "INTEGER", "description": "The ID of the best screenshot." },
        "answer": { "type": "STRING" },
        "reason": { "type": "STRING" }
      },
      "required": ["chosen_index", "answer", "reason"]
    }
  }]
}]

def perform_vector_search(query, limit=5):
    q = urllib.parse.quote(query)
    url = f"{API_BASE}/api/search?q={q}&k={limit}"
    try:
        with urllib.request.urlopen(url) as response:
            data = json.loads(response.read().decode())
            return data.get("results", [])
    except Exception as e:
        return []

def call_gemini(contents, tools=None):
    if not GEMINI_KEY:
        raise RuntimeError("Set GEMINI_API_KEY before running this debug script.")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent?key={GEMINI_KEY}"
    payload = {
        "contents": contents,
        "tools": tools,
        "generationConfig": { "temperature": 0.3, "maxOutputTokens": 1000 }
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    context = ssl._create_unverified_context()
    try:
        with urllib.request.urlopen(req, context=context) as response:
            return json.loads(response.read().decode())
    except urllib.error.HTTPError as e:
        print(f"Error: {e.read().decode()}")
        return None

def format_results_for_context(results):
    parts = []
    for r in results:
        preds = "; ".join([f"{p['rank']}. {p['label']}" for p in r.get('predictions', [])])
        desc = f"Image ID: {r['capture_id']}\nTime: {r['created_at']}\nPredictions: {preds}\n"
        parts.append(desc)
    return "\n---\n".join(parts)

def run_loop(query):
    print(f"Testing Query: {query}")
    
    # 1. Initial Prompt
    system_instruction = "You are Memorium. Search for memories using `search_vector_db`. When you find the answer, call `provide_answer`. The function `search_vector_db` will return text descriptions of images found. Read them carefully."
    
    # Assume 0 initial context for this test to force a search call
    history = [
        { "role": "user", "parts": [{ "text": f"{system_instruction}\n\nUser Question: {query}" }] }
    ]
    
    for i in range(5):
        print(f"\n[Turn {i+1}] Sending history length {len(history)}")
        resp = call_gemini(history, TOOLS_DEF)
        if not resp: break
        
        cand = resp["candidates"][0]["content"]
        history.append(cand) # Add model response
        
        parts = cand.get("parts", [])
        function_call = None
        for p in parts:
            if "functionCall" in p:
                function_call = p["functionCall"]
                print(f"  Model calls: {function_call['name']}({function_call['args']})")
            elif "text" in p:
                print(f"  Model thinks: {p['text']}")
        
        if function_call:
            fname = function_call["name"]
            fargs = function_call["args"]
            
            if fname == "search_vector_db":
                # Execute
                q_tool = fargs["query"]
                print(f"  Executing search for '{q_tool}'...")
                results = perform_vector_search(q_tool, limit=5)
                print(f"  Found {len(results)} results.")
                
                # Format output as DATA
                result_text = format_results_for_context(results)
                if not result_text: result_text = "No results found."
                
                # Add function response
                history.append({
                    "role": "function",
                    "parts": [{
                        "functionResponse": {
                            "name": fname,
                            "response": { "content": result_text } 
                        }
                    }]
                })
            elif fname == "provide_answer":
                print("  SUCCESS: Answer provided.")
                print(f"  Answer: {fargs['answer']}")
                return
        else:
            print("  Model did not call a function. Ending.")
            return

if __name__ == "__main__":
    run_loop("What code was I writing correctly?")
