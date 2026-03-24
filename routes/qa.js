const express = require("express");
const Question = require("../models/Question");
const router = express.Router();
const Groq = require("groq-sdk");
const multer = require("multer");
const fs = require("fs");
const Document = require("../models/Document");

const upload = multer({ dest: "uploads/" });
const embedText = require("../utils/embed");

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

function chunkText(text, maxChunkSize = 300) {
  // Split by sentence-ending punctuation, keeping the delimiter
  const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];
  const chunks = [];
  let currentChunk = "";
  let lastSentence = "";

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;

    if (
      currentChunk.length + trimmed.length > maxChunkSize &&
      currentChunk.length > 0
    ) {
      chunks.push(currentChunk.trim());
      // Start new chunk with overlap (last sentence of previous chunk)
      currentChunk = lastSentence + " " + trimmed;
    } else {
      currentChunk += (currentChunk ? " " : "") + trimmed;
    }
    lastSentence = trimmed;
  }

  if (currentChunk.trim()) {
    chunks.push(currentChunk.trim());
  }

  return chunks;
}

// function scoreChunk(chunkText, question) {
//   const questionWords = question.toLowerCase().split(" ");
//   const chunkLower = chunkText.toLowerCase();

//   let score = 0;

//   questionWords.forEach(word => {
//     if (chunkLower.includes(word)) {
//       score += 1;
//     }
//   });

//   return score;
// }

function cosineSimilarity(vecA, vecB) {
  const dot = vecA.reduce((sum, val, i) => sum + val * vecB[i], 0);

  const normA = Math.sqrt(vecA.reduce((sum, val) => sum + val * val, 0));

  const normB = Math.sqrt(vecB.reduce((sum, val) => sum + val * val, 0));

  return dot / (normA * normB);
}

router.post("/ask", async (req, res) => {
  try {
    const { question } = req.body;

    if (!question) {
      return res.status(400).json({ error: "Question is required" });
    }

    // 1️⃣ Get all documents
    const documents = await Document.find();

    let scoredChunks = [];
    const questionEmbedding = await embedText(question);

    documents.forEach((doc) => {
      doc.chunks.forEach((chunk) => {
        if (!chunk.embedding) return; // safety check

        const score = cosineSimilarity(questionEmbedding, chunk.embedding);

        scoredChunks.push({
          documentName: doc.name,
          text: chunk.text,
          score: score,
        });
      });
    });

    // 2️⃣ Sort by relevance
    scoredChunks.sort((a, b) => b.score - a.score);

    // 3️⃣ Take top 3 chunks
    scoredChunks.sort((a, b) => b.score - a.score);

    const topChunks = scoredChunks.slice(0, 5);

    // Debug: log retrieved chunks and their scores
    console.log("\n--- Top Retrieved Chunks ---");
    topChunks.forEach((c, i) => {
      console.log(
        `Chunk ${i + 1} (score: ${c.score.toFixed(4)}): "${c.text.substring(0, 80)}..."`,
      );
    });
    console.log("----------------------------\n");

    const context = topChunks.map((c) => c.text).join("\n\n");

    // 4️⃣ Send context to LLM
    const completion = await groq.chat.completions.create({
      model: "llama-3.1-8b-instant",
      messages: [
        {
          role: "system",
          content: `
        You are a question answering system.
        Answer the question using ONLY the provided context.
        If the context contains relevant information, summarize it.
        If the answer truly cannot be derived from the context, say:
        "Not found in documents."
        Do not use outside knowledge.
        `,
        },
        {
          role: "user",
          content: `Context:\n${context}\n\nQuestion: ${question}`,
        },
      ],
    });

    const aiResponse = completion.choices[0].message.content;

    // 5️⃣ Save to MongoDB (include sources!)
    const savedQA = await Question.create({
      question,
      answer: aiResponse,
      sources: topChunks,
    });

    res.json(savedQA);
  } catch (error) {
    console.error(error);
    // Detect credit/quota exhaustion from Groq or other generic 429s
    if (
      error.status === 429 ||
      (error.response && error.response.status === 429) ||
      (error.message && error.message.toLowerCase().includes("quota"))
    ) {
      return res.status(429).json({
        error: "Credits exhausted",
        detail:
          "You have reached your API limit for the day. Please check your external API balance or wait before trying again.",
      });
    }
    res.status(500).json({ error: "RAG failed" });
  }
});

router.get("/history", async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 10;
    const history = await Question.find().sort({ createdAt: -1 }).limit(limit);
    res.json(history);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to fetch history" });
  }
});

router.post("/upload", upload.single("file"), async (req, res) => {
  try {
    const filePath = req.file.path;
    const content = fs.readFileSync(filePath, "utf-8");

    const rawChunks = chunkText(content);

    let structuredChunks = [];

    for (let chunk of rawChunks) {
      const embedding = await embedText(chunk);

      structuredChunks.push({
        text: chunk,
        embedding: embedding,
      });
    }

    const doc = await Document.create({
      name: req.file.originalname,
      content: content,
      chunks: structuredChunks,
    });

    fs.unlinkSync(filePath); // delete temp file

    res.json(doc);
  } catch (error) {
    console.error(error);
    // Detect Hugging Face or other component quota exhaustion
    if (
      error.status === 429 ||
      (error.response && error.response.status === 429) ||
      (error.message && error.message.toLowerCase().includes("quota"))
    ) {
      return res.status(429).json({
        error: "Indexing limit reached",
        detail:
          "You have reached your embedding usage limit. Please wait or upgrade your API plan.",
      });
    }
    res.status(500).json({ error: "Upload failed" });
  }
});

router.get("/documents", async (req, res) => {
  try {
    const docs = await Document.find({}, { name: 1, createdAt: 1 });
    res.json(docs);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch documents" });
  }
});

router.get("/documents/:id", async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id, {
      name: 1,
      content: 1,
      createdAt: 1,
    });

    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }

    res.json(doc);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch document" });
  }
});

router.delete("/documents/all", async (req, res) => {
  try {
    await Document.deleteMany({});
    res.json({ message: "All documents deleted" });
  } catch (error) {
    res.status(500).json({ error: "Failed to delete documents" });
  }
});

module.exports = router;
