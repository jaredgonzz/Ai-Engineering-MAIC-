const { BedrockRuntimeClient, InvokeModelCommand } = require("@aws-sdk/client-bedrock-runtime");
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");

const bedrock = new BedrockRuntimeClient({ region: process.env.AWS_REGION });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const GUEST_DAILY_LIMIT = 10;
const GUEST_MAX_TOKENS = 300;
const MEMBER_MAX_TOKENS = 2000;
const TABLE_NAME = process.env.USAGE_TABLE;
const MODEL_ID = "us.anthropic.claude-3-5-haiku-20241022-v1:0";

const ALLOWED_GUEST_KEYWORDS = [
  "ai", "artificial intelligence", "machine learning", "maic", "madison",
  "club", "event", "meeting", "join", "membership", "schedule", "project",
  "neural network", "deep learning", "data science", "python", "nlp",
  "workshop", "speaker", "president", "vice president", "board", "officer",
  "founder", "team", "member", "jmu", "james madison", "harrisonburg",
  "mission", "program", "contact", "email", "linkedin", "beinvolved",
  "mason", "alex", "jack", "emily", "zachary", "ayan", "angeline",
  "codecademy", "joe holmes", "yi chen", "world", "orb",
  "nvtc", "cyber summit", "breeze", "conference",
  "llm", "gpt", "claude", "transformer", "hugging face", "pytorch", "tensorflow",
  "computer vision", "generative", "diffusion", "prompt", "fine-tuning",
  "career", "internship", "research", "resource", "learn", "help"
];

const SYSTEM_PROMPT = `You are the official MAIC assistant — the Madison Artificial Intelligence Club at James Madison University (JMU) in Harrisonburg, Virginia, established in 2025.

ABOUT MAIC:
MAIC brings together JMU students, industry professionals, and researchers to explore, build, and apply artificial intelligence — from weekly workshops to real-world projects. The club promotes ethical, responsible engagement with AI.

MISSION: Learn. Inspire. Teach. All Things AI.

CONTACT: madisonaiclub@gmail.com | James Madison University, Harrisonburg, VA 22807

PROGRAMS:
1. Technical Workshops — Weekly hands-on sessions led by Education Chair Zachary Johnson covering the latest AI models, tools, frameworks, and research. Members only.
2. Guest Speaker Series — Monthly sessions with industry professionals. Past speakers: Joe Holmes (Codecademy), Yi Chen (World/Orb). Members only.
3. Community Projects — Semester-long initiatives where members use AI on real-world challenges. Members only.

EXECUTIVE BOARD (Co-Founders):
- Mason Scofield — President
- Alex Hollenbeck — Vice President
- Jack Nelson — Secretary
- Emily LaVal — Treasurer
- Zachary Johnson — Education Chair
- Ayan Jan — Professional Relations
- Angeline Jackson — Social Media

NEWS: Featured in The Breeze (JMU student newspaper). Board members attended NVTC 10th Annual Cyber Summit.

MEMBERSHIP: Open to JMU students. Sign up via JMU BeInvolved or email the club. Affiliated with JMU Student Life.

Be friendly, encouraging, and concise. Only answer questions related to MAIC, its programs, team, AI topics, and JMU.`;

function getTodayKey() {
  return new Date().toISOString().split("T")[0];
}

function isTopicAllowed(message) {
  const lower = message.toLowerCase();
  return ALLOWED_GUEST_KEYWORDS.some(kw => lower.includes(kw));
}

exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "POST,OPTIONS"
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers, body: "" };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const { message, userId, isAuthenticated } = body;

    if (!message || message.trim().length === 0) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "Message is required" }) };
    }

    // Guest rate limiting and topic filtering
    if (!isAuthenticated) {
      if (!isTopicAllowed(message)) {
        return {
          statusCode: 403, headers,
          body: JSON.stringify({ 
            error: "As a guest, I can only answer questions about AI, machine learning, and the MAIC club. Sign in as a member for unrestricted access!"
          })
        };
      }

      const ip = event.requestContext?.identity?.sourceIp || "unknown";
      const usageKey = `guest#${ip}#${getTodayKey()}`;
      const usage = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { pk: usageKey } }));
      const count = usage.Item?.count || 0;

      if (count >= GUEST_DAILY_LIMIT) {
        return {
          statusCode: 429, headers,
          body: JSON.stringify({ 
            error: `Guest limit of ${GUEST_DAILY_LIMIT} messages per day reached. Sign in as a MAIC member for unlimited access!`
          })
        };
      }

      await ddb.send(new PutCommand({
        TableName: TABLE_NAME,
        Item: { pk: usageKey, count: count + 1, ttl: Math.floor(Date.now() / 1000) + 86400 }
      }));
    }

    const maxTokens = isAuthenticated ? MEMBER_MAX_TOKENS : GUEST_MAX_TOKENS;

    const response = await bedrock.send(new InvokeModelCommand({
      modelId: MODEL_ID,
      contentType: "application/json",
      accept: "application/json",
      body: JSON.stringify({
        anthropic_version: "bedrock-2023-05-31",
        max_tokens: maxTokens,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: message }]
      })
    }));

    const result = JSON.parse(new TextDecoder().decode(response.body));
    const reply = result.content[0].text;

    return {
      statusCode: 200, headers,
      body: JSON.stringify({ reply, isAuthenticated: !!isAuthenticated })
    };

  } catch (err) {
    console.error("Error:", err);
    return {
      statusCode: 500, headers,
      body: JSON.stringify({ error: "Something went wrong. Please try again." })
    };
  }
};
