"""Ops picture (ADR-0079 decision 4, issue #2887). Notes for anyone changing it.

A read model: one summary row per organisation item, kept up to date by
integration events, read in one call by the Operations Center. It imports no
product module; it learns about products only from the events their manifests
declare, and stores titles and times, never personal details.

Slice 1 holds one section, ``aviationmet`` (active aerodrome and wind-shear
warnings). Ops log and incident sections follow when those modules publish.
"""
