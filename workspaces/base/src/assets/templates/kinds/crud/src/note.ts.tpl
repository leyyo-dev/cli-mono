import { Field } from '@leyyo/core';
import { Entity, InLookup } from '@leyyo/entity';
import { FQN } from './leyyo/namespace.ts';

/** A note: a title and a text, kept in the collection `notes` of the entity store `main`. */
@Entity(FQN)
export class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InLookup('name')
  title!: string;
  @Field('leyyo.core.PlainText')
  text!: string;
}
