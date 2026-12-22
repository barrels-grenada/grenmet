/**
 * Where the desk reads the CAP 1.2 XML for one alert: the desk route
 * `/desk/alerts/<id>/xml`, which adds the staff token and proxies FastAPI's
 * `GET /cap/alerts/{id}/xml`. Unlike the public `/feeds/alerts/<identifier>.xml`
 * (Actual, Public only) it answers for every status, so Exercise and Test
 * alerts work too. The id is encoded as one path segment.
 */
export function capXmlPath(alertId: string): string {
  return `/desk/alerts/${encodeURIComponent(alertId)}/xml`;
}
