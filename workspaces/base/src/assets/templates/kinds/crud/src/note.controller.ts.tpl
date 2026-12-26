import { Fqn } from '@leyyo/core';
import { EntityController } from '@leyyo/entity-http';
import { Public } from '@leyyo/security';
import { Controller } from '@leyyo/server';
import { FQN } from './leyyo/namespace.ts';
import { NoteApi } from './note.api.ts';
import { Note } from './note.ts';

/**
 * The notes over HTTP: list, create, read, patch and delete, every route served by the entity's
 * repository. Open to everyone (`@Public`) in this sample; secure it before it goes live.
 */
@Controller()
@Fqn(FQN)
@Public()
export class NoteController extends EntityController(NoteApi, Note) {}
