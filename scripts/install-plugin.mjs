// Compatibility shim: legacy entry point delegates to the standalone bundled installer
// (no node_modules junctions, atomic staging/backup with rollback).
import './install.mjs';
