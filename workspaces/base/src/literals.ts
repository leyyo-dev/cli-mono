import { defineLiteral } from '@leyyo/core';
import { ConvertKeyItems } from './convert/convert-key.ts';
import { ConvertKindItems } from './convert/convert-kind.ts';
import { ConvertReasonItems } from './convert/convert-reason.ts';
import { NewTemplateItems } from './new/new-template.ts';

defineLiteral(ConvertKindItems, 'leyyo.cli.ConvertKind');
defineLiteral(ConvertKeyItems, 'leyyo.cli.ConvertKey');
defineLiteral(ConvertReasonItems, 'leyyo.cli.ConvertReason');
defineLiteral(NewTemplateItems, 'leyyo.cli.NewTemplate');
