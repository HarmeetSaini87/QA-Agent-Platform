import { aggregate } from '../src/utils/resolutionAggregator';
import { computeMetrics } from '../src/utils/metricsEngine';
import { deriveObservations } from '../src/utils/observationEngine';
import { deriveRecommendations } from '../src/utils/recommendationEngine';

async function main() {
  const stats = await aggregate({ telemetryDir: './data/telemetry/resolution' });
  console.log('=== AggregateStats ===');
  console.log(JSON.stringify(stats, null, 2));

  const metrics = computeMetrics(stats);
  console.log('\n=== ResolutionMetrics ===');
  console.log(JSON.stringify(metrics, null, 2));

  const observations = deriveObservations(metrics);
  console.log('\n=== Observations ===');
  console.log(JSON.stringify(observations, null, 2));

  const recommendations = deriveRecommendations(observations);
  console.log('\n=== Recommendations ===');
  console.log(JSON.stringify(recommendations, null, 2));
}

main().catch(e => { console.error('Pipeline error:', e.message, e.stack); process.exit(1); });
