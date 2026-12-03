import type { FastifyInstance } from 'fastify';
import { discoverDetails, discoverRows, discoverTrailer, dismiss, isKind, removeFromList, saveToList, undismiss, whyThis } from '../services/discover.js';
import { movieNight } from '../services/movie-night.js';
import { getTuning, resetTuning, setTuning } from '../services/tuning-store.js';
import { radarCards } from '../services/release-radar.js';
import { comingSoon } from '../services/coming-soon.js';

export default async function discoverRoutes(server: FastifyInstance) {
  server.get('/api/discover/coming-soon', async () => comingSoon());

  // Movie night: ?kind=movie|series&profiles=id,id (two or more shown profiles).
  server.get<{ Querystring: { kind?: string; profiles?: string } }>('/api/discover/movie-night', async (request, reply) => {
    const { kind, profiles = '' } = request.query;
    if (kind !== 'movie' && kind !== 'series') return reply.code(400).send({ message: 'Choose movie or series.' });
    const result = await movieNight(kind, profiles.split(',').filter(Boolean));
    return 'error' in result ? reply.code(400).send({ message: result.error }) : result;
  });

  // Tune my suggestions: this profile's three sliders.
  server.get('/api/taste-tuning', async () => getTuning());
  server.put('/api/taste-tuning', async request => setTuning(request.body));
  server.delete('/api/taste-tuning', async () => { resetTuning(); return getTuning(); });

  server.get<{ Params: { kind: string } }>('/api/discover/:kind', async (request, reply) => {
    if (!isKind(request.params.kind)) return reply.code(400).send({ message: 'Choose movie, series or artist.' });
    const rows = await discoverRows(request.params.kind);
    if (request.params.kind !== 'artist') return rows;
    const radar = await radarCards().catch(() => []);
    return radar.length ? { ...rows, rows: [{ id: 'release-radar', title: 'Release radar', kind: 'list' as const, items: radar }, ...rows.rows] } : rows;
  });

  server.get<{ Params: { kind: string; id: string } }>('/api/discover/:kind/:id', async (request, reply) => {
    if (!isKind(request.params.kind)) return reply.code(400).send({ message: 'Choose movie, series or artist.' });
    const found = await discoverDetails(request.params.kind, request.params.id);
    if (!found) return reply.code(404).send({ message: 'This title is not in Discover any more.' });
    const { meta: _meta, ...details } = found;
    return details;
  });

  server.get<{ Params: { kind: string; id: string } }>('/api/discover/:kind/:id/why', async (request, reply) => {
    if (!isKind(request.params.kind)) return reply.code(400).send({ message: 'Choose movie, series or artist.' });
    const why = await whyThis(request.params.kind, request.params.id);
    return why ?? reply.code(404).send({ message: 'This title is not in Discover any more.' });
  });

  server.get<{ Params: { kind: string; id: string } }>('/api/discover/:kind/:id/trailer', async (request, reply) => {
    if (!isKind(request.params.kind)) return reply.code(400).send({ message: 'Choose movie, series or artist.' });
    return { youtubeId: await discoverTrailer(request.params.kind, request.params.id).catch(() => null) };
  });

  // "Not interested": hidden for this profile, and counted against the title's genres, decade and so on.
  server.post<{ Params: { kind: string; id: string } }>('/api/discover/:kind/:id/dismiss', async (request, reply) => {
    if (!isKind(request.params.kind) || !(await dismiss(request.params.kind, request.params.id))) return reply.code(404).send({ message: 'This title is not in Discover any more.' });
    return { ok: true };
  });

  server.delete<{ Params: { kind: string; id: string } }>('/api/discover/:kind/:id/dismiss', async (request, reply) => {
    if (!isKind(request.params.kind)) return reply.code(400).send({ message: 'Choose movie, series or artist.' });
    undismiss(request.params.kind, request.params.id);
    return { ok: true };
  });

  // My list: saved now, requested when the film is out at home or the show has premiered.
  server.post<{ Params: { kind: string; id: string } }>('/api/discover/:kind/:id/save', async (request, reply) => {
    if (!isKind(request.params.kind) || request.params.kind === 'artist') return reply.code(400).send({ message: 'Only films and shows can be saved to My list.' });
    if (!(await saveToList(request.params.kind, request.params.id))) return reply.code(409).send({ message: 'This title is already out or not in Discover any more. Request it instead.' });
    return { ok: true };
  });

  server.delete<{ Params: { kind: string; id: string } }>('/api/discover/:kind/:id/save', async (request, reply) => {
    if (!isKind(request.params.kind)) return reply.code(400).send({ message: 'Choose movie or series.' });
    removeFromList(request.params.kind, request.params.id);
    return { ok: true };
  });
}
