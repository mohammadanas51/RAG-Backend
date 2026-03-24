const mongoose = require("mongoose");

const questionSchema = new mongoose.Schema(
  {
    question: {
      type: String,
      required: true,
    },
    answer: {
      type: String,
      required: true,
    },
    sources: [
    {
      documentName: String,
      text: String,
      score: Number
    }
  ]
  },
  { timestamps: true }
);

module.exports = mongoose.model("Question", questionSchema);
