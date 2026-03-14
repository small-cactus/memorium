import urllib.request
import json
import ssl
import os

GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_MODEL = "gemini-2.5-flash"
API_BASE = "http://localhost:8765"

TOOLS_DEF = [{
  "function_declarations": [{
    "name": "search_vector_db",
    "description": "Search visual memories.",
    "parameters": {
      "type": "OBJECT",
      "properties": {
        "query": { "type": "STRING" }
      },
      "required": ["query"]
    }
  }, {
    "name": "provide_answer",
    "description": "Answer user.",
    "parameters": {
      "type": "OBJECT",
      "properties": {
        "answer": { "type": "STRING" }
      },
      "required": ["answer"]
    }
  }]
}]

def call_gemini(contents):
    if not GEMINI_KEY:
        raise RuntimeError("Set GEMINI_API_KEY before running this debug script.")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent?key={GEMINI_KEY}"
    payload = {
        "contents": contents,
        "tools": TOOLS_DEF,
        "generationConfig": { "temperature": 0.1 }
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    context = ssl._create_unverified_context()
    try:
        with urllib.request.urlopen(req, context=context) as response:
            return json.loads(response.read().decode())
    except urllib.error.HTTPError as e:
        print(e.read().decode())
        return None

def run():
    print("Testing Linear History with Mock Image...")
    
    # 1. Initial State (Assume empty initial search)
    history = [{ 
        "role": "user", 
        "parts": [{ "text": "System: You are a visual assistant. User: What specific python function is on screen?\nInitial Context: None." }] 
    }]

    # 2. Turn 1
    print("\n--- Turn 1 (Expect Search) ---")
    resp = call_gemini(history)
    cand = resp["candidates"][0]["content"]
    history.append(cand)
    
    # Check for functionality
    func = cand["parts"][0].get("functionCall")
    if not func:
        print(f"Failed: Model didn't search. Response: {cand['parts'][0].get('text')}")
        return
    print(f"Model called: {func['name']}")
    
    # 3. Simulate Execution
    print("\n--- Simulating Tool Execution ---")
    # Append Function Response
    history.append({
        "role": "function",
        "parts": [{ "functionResponse": { "name": "search_vector_db", "response": { "found": 1 } } }]
    })
    
    # Append USER DATA (Mock Image)
    print("Injecting Mock Data: 'Image showing def hello_world(): print(1)'")
    history.append({
        "role": "user",
        "parts": [{ "text": "Here are the new results found:\n[Image 1] Description: Screen showing code `def hello_world(): print('success')`" }]
    })

    # 4. Turn 2 (Expect Answer)
    print("\n--- Turn 2 (Expect Answer) ---")
    resp = call_gemini(history)
    cand = resp["candidates"][0]["content"]
    
    func = cand["parts"][0].get("functionCall")
    if func and func["name"] == "provide_answer":
        print(f"SUCCESS! Answer: {func['args']['answer']}")
    else:
        text = cand["parts"][0].get("text")
        print(f"Failed or chatted: {text}")

if __name__ == "__main__":
    run()
