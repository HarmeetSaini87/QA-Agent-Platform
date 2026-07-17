/**
 * defaultExtractors.ts — Operational Platform (Bucket A, WP-O6)
 *
 * Wires each producer's index extractor into the registry.
 *
 * Registration is EXPLICIT, not an import side-effect. An index may be built in a
 * process that never loads the producers — an offline analytics job reading only
 * the NDJSON streams, for example — and a side-effect registration would silently
 * yield no secondary keys there, which looks identical to "no such events".
 * Calling this makes the key set a decision rather than an accident of imports.
 *
 * The extractors themselves live WITH their producers (Payload Authority Law):
 * this module only wires, it does not know any payload shape.
 */
import { registerIndexExtractor } from './operationalIndex';
import { healingIndexExtractor }  from '../producers/healingProducer';
import { resolverIndexExtractor } from '../producers/resolverProducer';

/**
 * Register the extractors for every producer wired today.
 *
 * Widget is absent on purpose: WP-O5 (widget wiring) is deferred post-W0 per
 * ADR-002, so no widget envelope exists yet. Its `framework` / `widget` secondary
 * keys arrive with that WP — registering a speculative extractor now would claim
 * a capability the platform does not have.
 */
export function registerDefaultExtractors(): void {
  registerIndexExtractor('healing',  healingIndexExtractor);
  registerIndexExtractor('resolver', resolverIndexExtractor);
}
