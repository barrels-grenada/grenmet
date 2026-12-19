"""Drafts awaiting a second person (issue #4445, epic #4459). Notes for anyone changing it.

A read-only inbox over work that other modules own. This module imports no
product module (ADR-0077): each product registers one source from its manifest
(registrations), and the source applies that product's own permission and
second-person rule. Nothing is stored.
"""
