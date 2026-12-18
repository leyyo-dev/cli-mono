import { HttpApi } from '@leyyo/common-http';
import { EntityApi } from '@leyyo/entity-http';
import { Note } from './note.ts';

/** The routes of the notes: list, create, read, patch and delete. */
@HttpApi('/notes')
export class NoteApi extends EntityApi(Note, {
  routes: ['list', 'create', 'one', 'patch', 'remove'],
}) {}
