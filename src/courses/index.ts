import type { CourseDef } from '../world/course';
import { skills } from './skills';
import { pinewood } from './pinewood';
import { dirtyard } from './dirtyard';
import { canyon } from './canyon';
import { timbercoast } from './timbercoast';
import { harbour } from './harbour';
import { glacier } from './glacier';
import { highland } from './highland';
import { nightfall } from './nightfall';

/** Course list in career order. */
export const COURSES: CourseDef[] = [skills, pinewood, dirtyard, canyon, timbercoast, harbour, glacier, highland, nightfall];
