import { defineLiteral } from '@leyyo/core';
import { ConvertKeyItems } from './convert/convert-key.ts';
import { ConvertKindItems } from './convert/convert-kind.ts';
import { ConvertReasonItems } from './convert/convert-reason.ts';
import { NewTemplateItems } from './new/new-template.ts';
import { FQN } from './leyyo/namespace.ts';

defineLiteral(ConvertKindItems, FQN.of('ConvertKind'));
defineLiteral(ConvertKeyItems, FQN.of('ConvertKey'));
defineLiteral(ConvertReasonItems, FQN.of('ConvertReason'));
defineLiteral(NewTemplateItems, FQN.of('NewTemplate'));
