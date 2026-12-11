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

  preparePrompt(query, entries) {
    const context = entries.map((entry, index) => `[Source ${index + 1}] ${entry.question}\n${entry.answer}`).join('\n\n');
    return JSON.stringify({ approvedEvidence: context, visitorMessage: query });
  }
}

module.exports = RagProvider;