const fs = require('node:fs');
const path = require('node:path');

class RagProvider {
  constructor() {
    // Fixed approved source only. Never resolve paths supplied by visitors.
    this.filePath = path.join(__dirname, '..', 'data', 'portfolio-knowledge.md');
    this.stopWords = new Set('a am an and are about does for how i in is it me of on she subhadra srivatsan tell the to what when where which who why you her have has with can this that'.split(' '));
  }

  loadEntries() {
    const markdown = fs.readFileSync(this.filePath, 'utf8');
    return markdown.split(/^## /m).slice(1).map(section => {
      const newline = section.indexOf('\n');
      return { question: section.slice(0, newline).trim(), answer: section.slice(newline + 1).trim() };
    }).filter(entry => entry.question && entry.answer);
  }

  normalize(value) {
    return value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  keywords(value) {
    return new Set(this.normalize(value).split(' ').filter(word => word && !this.stopWords.has(word)));
  }

  retrieve(query, limit = 4) {
    const normalized = this.normalize(query);
    if (!normalized) return [];
    const words = this.keywords(query);
    const entries = this.loadEntries();
    const frequencies = new Map();
    for (const entry of entries) {
      for (const word of this.keywords(entry.question + ' ' + entry.answer)) {
        frequencies.set(word, (frequencies.get(word) || 0) + 1);
      }
    }
    return entries.map(entry => {
      const title = this.keywords(entry.question);
      const body = this.keywords(entry.answer);
      let score = 0;
      for (const word of words) {
        const weight = Math.log(1 + entries.length / (frequencies.get(word) || 1));
        if (title.has(word)) score += weight * 2;
        else if (body.has(word)) score += weight;
      }
      if (this.normalize(entry.question) === normalized) score += 10;
      // Normalize for document length so large skill lists do not win every query.
      score /= Math.sqrt(Math.max(body.size, 1));
      return { ...entry, score };
    }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
  }

  async retrieveRelevant(query, limit = 4) {
    if (!this.normalize(query)) return [];
    const lexical = this.retrieve(query, limit);
    if (!process.env.OPENAI_API_KEY && !this.embeddingClient) return lexical;
    if (Date.now() < (this.embeddingRetryAfter || 0)) return lexical;
    try {
      if (!this.embeddingClient) {
        const OpenAI = require('openai');
        this.embeddingClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 15000, maxRetries: 0 });
      }
      const entries = this.loadEntries();
      const fingerprint = JSON.stringify(entries);
      if (!this.embeddingIndex || this.embeddingIndex.fingerprint !== fingerprint) {
        const pending = this.embeddingClient.embeddings.create({
          model: 'text-embedding-3-small',
          input: entries.map(entry => entry.question + '\n' + entry.answer),
          encoding_format: 'float',
        }).then(result => result.data.sort((a, b) => a.index - b.index).map(item => item.embedding));
        this.embeddingIndex = { fingerprint, pending };
      }
      // Reuse one in-flight index build across concurrent requests. Index invalidates
      // when approved contents change; never persist visitor questions or vectors.
      const index = this.embeddingIndex;
      const vectors = await index.pending;
      if (vectors.length !== entries.length) throw new Error('Invalid embedding index');
      const result = await this.embeddingClient.embeddings.create({
        model: 'text-embedding-3-small', input: query.slice(0, 12000), encoding_format: 'float',
      });
      const queryVector = result.data[0].embedding;
      const cosine = vector => {
        if (vector.length !== queryVector.length) throw new Error('Embedding dimensions differ');
        let dot = 0, norm = 0, queryNorm = 0;
        for (let i = 0; i < vector.length; i++) {
          dot += vector[i] * queryVector[i];
          norm += vector[i] ** 2;
          queryNorm += queryVector[i] ** 2;
        }
        return dot / (Math.sqrt(norm * queryNorm) || 1);
      };
      const semantic = entries.map((entry, i) => ({ ...entry, score: cosine(vectors[i]) }))
        .filter(entry => entry.score >= 0.2).sort((a, b) => b.score - a.score);
      // Fuse ranks rather than combining incompatible lexical and cosine scores.
      const ranked = new Map();
      for (const [list, weight] of [[semantic, 2], [lexical, 1]]) {
        list.forEach((entry, rank) => {
          const previous = ranked.get(entry.question);
          ranked.set(entry.question, { ...entry, score: (previous?.score || 0) + weight / (10 + rank) });
        });
      }
      const selected = [...ranked.values()].sort((a, b) => b.score - a.score).slice(0, limit);
      // Always carry qualifications alongside achievements, including JD comparisons.
      const qualifications = entries.find(entry => entry.question.startsWith('What are the limits'));
      if (qualifications && selected.length && !selected.some(entry => entry.question === qualifications.question)) {
        selected.push(qualifications);
      }
      return selected;
    } catch {
      this.embeddingIndex = null;
      this.embeddingRetryAfter = Date.now() + 60000;
      console.warn('Semantic retrieval unavailable; using keyword retrieval for 60 seconds.');
      return lexical;
    }
  }

  preparePrompt(query, entries) {
    const context = entries.map((entry, index) => `[Source ${index + 1}] ${entry.question}\n${entry.answer}`).join('\n\n');
    return JSON.stringify({ approvedEvidence: context, visitorMessage: query });
  }
}

module.exports = RagProvider;