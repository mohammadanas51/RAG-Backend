const mongoose = require("mongoose");

const chunkSchema = new mongoose.Schema({
  text: String,
});

const documentSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
    },
    content: {
      type: String,
      required: true,
    },
    chunks: [
    {
      text: String,
      embedding: [Number]
    }
  ]
  },
  { timestamps: true }
);

module.exports = mongoose.model("Document", documentSchema);
