import {
  Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn, CreateDateColumn, Index,
} from 'typeorm';
import { Provider } from './provider.entity';
import { Staff } from './staff.entity';

@Entity('time_blocks')
@Index(['providerId', 'startDate', 'endDate'])
export class TimeBlock {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  providerId: string;

  @ManyToOne(() => Provider)
  @JoinColumn({ name: 'providerId' })
  provider: Provider;

  @Column({ type: 'date' })
  startDate: string;

  @Column({ type: 'date' })
  endDate: string;

  @Column({ type: 'time', nullable: true })
  startTime: string;

  @Column({ type: 'time', nullable: true })
  endTime: string;

  @Column({ type: 'boolean', default: false })
  isAllDay: boolean;

  /**
   * NULL = whole provider (as today). Set = absence of one team member
   * (spec 1.0.7 §1.4; full days only in 1.0.7).
   */
  @Column({ type: 'uuid', nullable: true })
  @Index()
  staffId: string | null;

  @ManyToOne(() => Staff, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'staffId' })
  staff: Staff | null;

  @Column({ type: 'varchar', nullable: true })
  reason: string; // Urlaub | Krank | Pause | Sonstiges

  @CreateDateColumn()
  createdAt: Date;
}
