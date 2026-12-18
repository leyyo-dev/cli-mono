import { Injectable } from '@leyyo/core';
import { Repo } from '@leyyo/entity';
import { Note } from './note.ts';

/** The notes in the collection `notes` of the entity store `main`. */
@Injectable()
export class NoteRepo extends Repo<Note> {
  constructor() {
    super(Note, { collection: 'notes' });
  }
}
