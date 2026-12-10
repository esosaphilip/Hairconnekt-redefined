import {
  Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn, Unique, Index,
} from 'typeorm';
import { Staff } from './staff.entity';

/**
 * A team member's weekly working hours (spec 1.0.7 §1.3).
 * Same shape as `availability_schedules` (which stays = salon opening hours, untouched).
 */
@Entity('staff_schedules')
@Unique(['staffId', 'dayOfWeek'])
@Index(['staffId', 'dayOfWeek'])
export class StaffSchedule {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  staffId: string;

  @ManyToOne(() => Staff)
  @JoinColumn({ name: 'staffId' })
  staff: Staff;

  @Column({ type: 'int' }) // 0=Sunday, 1=Monday, ..., 6=Saturday
  dayOfWeek: number;

  @Column({ type: 'boolean', default: false })
  isOpen: boolean;

  @Column({ type: 'time', nullable: true })
  openTime: string | null; // HH:mm

  @Column({ type: 'time', nullable: true })
  closeTime: string | null; // HH:mm
}
